use crate::fs_browser::ExifSummary;
use crate::media::ensure_thumbnail_and_exif;
use once_cell::sync::Lazy;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter};

static ACTIVE_GEN: Lazy<AtomicU64> = Lazy::new(|| AtomicU64::new(0));

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbReadyItem {
    pub path: String,
    pub ok: bool,
    pub width: u32,
    pub height: u32,
    pub exif: ExifSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbBatchEvent {
    pub folder: String,
    pub job_id: u64,
    pub completed: usize,
    pub total: usize,
    pub threads: usize,
    pub done: bool,
    pub items: Vec<ThumbReadyItem>,
}

pub fn cancel_active_thumb_job() {
    ACTIVE_GEN.fetch_add(1, Ordering::SeqCst);
}

/// Starts a cancellable, batched, all-CPU-core thumbnail + EXIF generation job for ONLY the current folder.
/// Uses caller-supplied `job_id` synchronously so the frontend never misses early batch events.
pub fn start_folder_thumb_job(
    app: AppHandle,
    job_id: u64,
    folder: String,
    paths: Vec<String>,
    thumb_size: u32,
) -> u64 {
    ACTIVE_GEN.store(job_id, Ordering::SeqCst);
    let total = paths.len();
    let threads = rayon::current_num_threads();

    if total == 0 {
        let _ = app.emit(
            "thumbs-batch",
            ThumbBatchEvent {
                folder,
                job_id,
                completed: 0,
                total: 0,
                threads,
                done: true,
                items: Vec::new(),
            },
        );
        return job_id;
    }

    // Batch size matches CPU thread count (clamped 12..32) so ALL logical cores stay 100% saturated
    // while streaming visible progress updates to the UI every batch!
    let batch_size = threads.clamp(12, 32);

    std::thread::spawn(move || {
        let mut completed = 0usize;

        for chunk in paths.chunks(batch_size) {
            if ACTIVE_GEN.load(Ordering::SeqCst) != job_id {
                return;
            }

            let results: Vec<ThumbReadyItem> = chunk
                .par_iter()
                .map(|p_str| {
                    if ACTIVE_GEN.load(Ordering::SeqCst) != job_id {
                        return ThumbReadyItem {
                            path: p_str.clone(),
                            ok: false,
                            width: 0,
                            height: 0,
                            exif: ExifSummary::default(),
                        };
                    }
                    match ensure_thumbnail_and_exif(Path::new(p_str), thumb_size) {
                        Ok((exif, (w, h))) => ThumbReadyItem {
                            path: p_str.clone(),
                            ok: true,
                            width: w,
                            height: h,
                            exif,
                        },
                        Err(_) => ThumbReadyItem {
                            path: p_str.clone(),
                            ok: false,
                            width: 0,
                            height: 0,
                            exif: ExifSummary::default(),
                        },
                    }
                })
                .collect();

            if ACTIVE_GEN.load(Ordering::SeqCst) != job_id {
                return;
            }

            completed += results.len();
            let done = completed >= total;

            let _ = app.emit(
                "thumbs-batch",
                ThumbBatchEvent {
                    folder: folder.clone(),
                    job_id,
                    completed,
                    total,
                    threads,
                    done,
                    items: results,
                },
            );
        }
    });

    job_id
}
