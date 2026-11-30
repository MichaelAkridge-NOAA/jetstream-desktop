//! Cloud bucket analysis: what a bucket or folder holds, what's big, old or junk.
//! One flat listing pass, read-only; progress counters can be polled while it runs.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::Result;
use regex::Regex;
use serde::Serialize;

use crate::audit::{compile, DEFAULT_PATTERNS};
use crate::browse::folder_prefix;
use crate::fileops::parse_rfc3339;
use crate::gcs::{GcsClient, ObjectInfo};
use crate::scan::{category, sorted_buckets, Bucket, FileGroup, FileItem, ScanOptions, TopN};

/// Live counters for progress display; also the cancel switch.
#[derive(Default)]
pub struct BucketScanProgress {
    pub objects: AtomicU64,
    pub bytes: AtomicU64,
    pub cancel: AtomicBool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BucketScanReport {
    pub bucket: String,
    pub prefix: String,
    pub objects: u64,
    pub folders: u64,
    pub bytes: u64,
    /// `files` is the object count per storage class.
    pub storage_classes: Vec<Bucket>,
    pub categories: Vec<Bucket>,
    pub extensions: Vec<Bucket>,
    pub top_folders: Vec<Bucket>,
    /// Paths are relative to `prefix`; `modified` is the upload (updated) time.
    pub largest_objects: Vec<FileItem>,
    /// STANDARD objects not replaced for `archive_age_days` (Cloud Storage doesn't record reads).
    pub cold: FileGroup,
    pub junk: FileGroup,
    pub oldest_updated: Option<i64>,
    pub newest_updated: Option<i64>,
    /// Original file modified times, where the uploader recorded them.
    pub oldest_modified: Option<i64>,
    pub newest_modified: Option<i64>,
    pub elapsed_seconds: f64,
    pub cancelled: bool,
}

type Totals<K> = HashMap<K, (u64, u64)>;

fn add_to<K: std::hash::Hash + Eq>(map: &mut Totals<K>, key: K, size: u64) {
    let e = map.entry(key).or_default();
    e.0 += 1;
    e.1 += size;
}

fn widen(range: &mut (Option<i64>, Option<i64>), value: i64) {
    range.0 = Some(range.0.map_or(value, |o| o.min(value)));
    range.1 = Some(range.1.map_or(value, |n| n.max(value)));
}

/// Running totals for one scan; fed one object at a time.
pub struct Tally {
    prefix: String,
    junk_patterns: Vec<(String, Regex)>,
    cold_cutoff: i64,
    objects: u64,
    bytes: u64,
    folders: HashSet<String>,
    classes: Totals<String>,
    categories: Totals<&'static str>,
    extensions: Totals<String>,
    tops: Totals<String>,
    largest: TopN,
    cold: (u64, u64, TopN),
    junk: (u64, u64, TopN),
    updated: (Option<i64>, Option<i64>),
    modified: (Option<i64>, Option<i64>),
}

impl Tally {
    pub fn new(prefix: &str, junk_patterns: Vec<(String, Regex)>, opts: &ScanOptions, now: i64) -> Self {
        Self {
            prefix: folder_prefix(prefix),
            junk_patterns,
            cold_cutoff: now - (opts.archive_age_days as i64) * 86_400,
            objects: 0,
            bytes: 0,
            folders: HashSet::new(),
            classes: HashMap::new(),
            categories: HashMap::new(),
            extensions: HashMap::new(),
            tops: HashMap::new(),
            largest: TopN::new(opts.top_n),
            cold: (0, 0, TopN::new(opts.top_n)),
            junk: (0, 0, TopN::new(opts.top_n)),
            updated: (None, None),
            modified: (None, None),
        }
    }

    fn add_folders(&mut self, rel: &str) {
        // Deepest first: once a folder is known, its parents are too.
        let mut end = rel.len();
        while let Some(slash) = rel[..end].rfind('/') {
            if !self.folders.insert(rel[..slash].to_string()) {
                break;
            }
            end = slash;
        }
    }

    pub fn add(&mut self, object: &ObjectInfo) {
        let rel = object.name.strip_prefix(&self.prefix).unwrap_or(&object.name);
        if rel.is_empty() || rel.ends_with('/') {
            // Zero-byte "folder marker" objects.
            if !rel.is_empty() {
                self.add_folders(rel);
            }
            if object.size == 0 {
                return;
            }
        }
        self.add_folders(rel);
        let size = object.size;
        self.objects += 1;
        self.bytes += size;

        let name_lower = rel.rsplit('/').next().unwrap_or(rel).to_lowercase();
        let ext = Path::new(&name_lower).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
        let class = object.storage_class.clone().unwrap_or_else(|| "STANDARD".into());
        let top = rel.split_once('/').map(|(first, _)| first).unwrap_or("");
        add_to(&mut self.tops, top.to_string(), size);
        add_to(&mut self.categories, category(&ext), size);
        add_to(&mut self.extensions, if ext.is_empty() { "(none)".into() } else { format!(".{ext}") }, size);

        let updated = object.updated.as_deref().and_then(parse_rfc3339);
        if let Some(u) = updated {
            widen(&mut self.updated, u);
        }
        if let Some(m) = object.file_mtime() {
            widen(&mut self.modified, m);
        }
        let item = FileItem { bytes: size, path: rel.to_string(), modified: updated.unwrap_or(0).max(0) as u64 };
        if self.junk_patterns.iter().any(|(_, re)| re.is_match(&object.name)) {
            self.junk.0 += 1;
            self.junk.1 += size;
            self.junk.2.push(item.clone());
        }
        if class == "STANDARD" && updated.is_some_and(|u| u < self.cold_cutoff) {
            self.cold.0 += 1;
            self.cold.1 += size;
            self.cold.2.push(item.clone());
        }
        add_to(&mut self.classes, class, size);
        self.largest.push(item);
    }

    pub fn finish(self, bucket: &str, elapsed_seconds: f64, cancelled: bool) -> BucketScanReport {
        let mut top_folders: Vec<Bucket> = self
            .tops
            .into_iter()
            .map(|(name, (files, bytes))| Bucket { name: if name.is_empty() { "(files in this folder)".into() } else { name }, files, bytes })
            .collect();
        top_folders.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
        top_folders.truncate(50);
        BucketScanReport {
            bucket: bucket.to_string(),
            prefix: self.prefix,
            objects: self.objects,
            folders: self.folders.len() as u64,
            bytes: self.bytes,
            storage_classes: sorted_buckets(self.classes, 10),
            categories: sorted_buckets(self.categories, 20),
            extensions: sorted_buckets(self.extensions, 15),
            top_folders,
            largest_objects: self.largest.into_sorted(),
            cold: FileGroup { files: self.cold.0, bytes: self.cold.1, examples: self.cold.2.into_sorted() },
            junk: FileGroup { files: self.junk.0, bytes: self.junk.1, examples: self.junk.2.into_sorted() },
            oldest_updated: self.updated.0,
            newest_updated: self.updated.1,
            oldest_modified: self.modified.0,
            newest_modified: self.modified.1,
            elapsed_seconds: (elapsed_seconds * 1000.0).round() / 1000.0,
            cancelled,
        }
    }
}

/// Analyze every object under gs://bucket/prefix. Stopping returns what was counted so far.
pub async fn scan_bucket(
    client: &GcsClient,
    bucket: &str,
    prefix: &str,
    opts: &ScanOptions,
    progress: &BucketScanProgress,
) -> Result<BucketScanReport> {
    let started = Instant::now();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let patterns: Vec<String> = DEFAULT_PATTERNS.iter().map(|p| p.to_string()).collect();
    let mut tally = Tally::new(prefix, compile(&patterns)?, opts, now);
    let listed_prefix = tally.prefix.clone();
    let mut token: Option<String> = None;
    let mut cancelled = false;
    loop {
        if progress.cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let page = client.list_flat(bucket, &listed_prefix, token.as_deref()).await?;
        for object in &page.objects {
            tally.add(object);
            progress.objects.fetch_add(1, Ordering::Relaxed);
            progress.bytes.fetch_add(object.size, Ordering::Relaxed);
        }
        match page.next_page_token {
            Some(next) => token = Some(next),
            None => break,
        }
    }
    Ok(tally.finish(bucket, started.elapsed().as_secs_f64(), cancelled))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn obj(name: &str, size: u64, class: Option<&str>, updated: &str) -> ObjectInfo {
        ObjectInfo {
            name: name.into(),
            size,
            storage_class: class.map(Into::into),
            updated: Some(updated.into()),
            ..Default::default()
        }
    }

    fn tally(prefix: &str) -> Tally {
        let patterns: Vec<String> = DEFAULT_PATTERNS.iter().map(|p| p.to_string()).collect();
        Tally::new(prefix, compile(&patterns).unwrap(), &ScanOptions { top_n: 3, ..Default::default() }, NOW)
    }

    #[test]
    fn summarizes_objects_under_a_prefix() {
        let recent = "2027-01-01T00:00:00Z";
        let old = "2020-01-01T00:00:00Z";
        let mut t = tally("proj");
        for o in [
            obj("proj/", 0, None, recent),
            obj("proj/readme.txt", 10, None, recent),
            obj("proj/photos/a.jpg", 1000, Some("STANDARD"), old),
            obj("proj/photos/b.JPG", 3000, Some("NEARLINE"), old),
            obj("proj/photos/Thumbs.db", 5, None, recent),
            obj("proj/video/deep/clip.mp4", 5000, Some("ARCHIVE"), recent),
            obj("proj/video/deep/", 0, None, recent),
            obj("proj/empty/", 0, None, recent),
        ] {
            t.add(&o);
        }
        let r = t.finish("bk", 1.23456, false);

        assert_eq!(r.prefix, "proj/");
        assert_eq!((r.objects, r.bytes), (5, 10 + 1000 + 3000 + 5 + 5000));
        assert_eq!(r.folders, 4); // photos, video, video/deep, empty
        assert_eq!(r.top_folders[0].name, "video");
        assert_eq!(r.top_folders.iter().find(|f| f.name == "(files in this folder)").unwrap().files, 1);

        let images = r.categories.iter().find(|c| c.name == "Images").unwrap();
        assert_eq!((images.files, images.bytes), (2, 4000));
        let standard = r.storage_classes.iter().find(|c| c.name == "STANDARD").unwrap();
        assert_eq!((standard.files, standard.bytes), (3, 1015));

        let largest: Vec<_> = r.largest_objects.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(largest, ["video/deep/clip.mp4", "photos/b.JPG", "photos/a.jpg"]);
        assert_eq!((r.junk.files, r.junk.bytes), (1, 5));
        // Only STANDARD objects count as cold; the old NEARLINE one is already cheaper.
        assert_eq!((r.cold.files, r.cold.bytes), (1, 1000));
        assert_eq!(r.oldest_updated, parse_rfc3339(old));
        assert_eq!(r.elapsed_seconds, 1.235);
    }
}
