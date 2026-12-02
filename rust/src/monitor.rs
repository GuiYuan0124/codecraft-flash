//! Per-call progress and cancellation. Byte counters advance on completed intervals.
//! The displayed percentage also tracks compressed frames acknowledged within an interval.
use crate::error;
use anyhow::{ensure, Result};
use serde::Serialize;
use std::{cell::RefCell, rc::Rc};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub stage: &'static str,
    pub completed_bytes: usize,
    pub stage_bytes: usize,
    pub total_bytes: usize,
    pub percent: usize,
    pub retries: usize,
}

pub type Observer = Rc<dyn Fn(Option<&Progress>) -> bool>;

enum Update {
    Begin {
        bytes: usize,
        write: bool,
        readback: bool,
    },
    WriteFrame {
        interval_bytes: usize,
    },
    Stage(&'static str, usize),
    WriteTotal(usize),
    Retry,
    Poll,
}
type Listener = Rc<dyn Fn(Update) -> bool>;
thread_local! {static HOOK:RefCell<Option<Listener>>=const {RefCell::new(None)};}

#[derive(Default)]
struct Tracker {
    bytes: usize,
    readback: bool,
    percent: usize,
    written: usize,
    write_total: usize,
    verified: usize,
    read: usize,
    retries: usize,
    phase: &'static str,
}
impl Tracker {
    fn update(&mut self, update: Update) -> Option<Progress> {
        // The device returns one MD5 reply per manifest range. Give its work a
        // smaller share than transferring data so that reply doesn't claim half a flash.
        const TRANSFER_WEIGHT: u64 = 6;
        let mut frame_bytes = 0;
        let stage = match update {
            Update::Poll => return None,
            Update::Begin {
                bytes,
                write,
                readback,
            } => {
                *self = Self {
                    bytes,
                    readback,
                    write_total: if write { bytes } else { 0 },
                    phase: "prepare",
                    ..Self::default()
                };
                self.phase
            }
            Update::WriteFrame { interval_bytes } => {
                frame_bytes = interval_bytes;
                "write"
            }
            Update::Stage(stage, n) => {
                self.phase = stage;
                match stage {
                    "write" => self.written = n,
                    "verify" => self.verified = n,
                    "readback" => self.read = n,
                    _ => (),
                }
                stage
            }
            Update::WriteTotal(n) => {
                self.write_total = n;
                return None;
            }
            Update::Retry => {
                self.retries += 1;
                if self.phase == "readback" {
                    "readback-retry"
                } else {
                    "retry"
                }
            }
        };
        if self.bytes == 0 {
            return None;
        }
        let (stage_bytes, total_bytes) = match self.phase {
            "write" => (self.written, self.write_total),
            "verify" => (self.verified, self.bytes),
            "readback" => (self.read, self.bytes),
            _ => (0, 0),
        };
        let percent = if stage == "done" {
            100
        } else {
            let transfer_total = self.write_total + if self.readback { self.bytes } else { 0 };
            let total = transfer_total as u64 * TRANSFER_WEIGHT + self.bytes as u64;
            let transfer = (self.written + frame_bytes + self.read) as u64;
            let work = transfer * TRANSFER_WEIGHT + self.verified as u64;
            (work * 100 / total).min(99) as usize
        };
        // Replaying an interval covers the same frames. Keep the displayed
        // high-water mark and emit intermediate frames only at a new whole percent.
        if matches!(update, Update::WriteFrame { .. }) && percent <= self.percent {
            return None;
        }
        self.percent = self.percent.max(percent);
        Some(Progress {
            stage,
            completed_bytes: self.written,
            stage_bytes,
            total_bytes,
            percent: self.percent,
            retries: self.retries,
        })
    }
}

pub fn observe_progress<T>(hook: Observer, work: impl FnOnce() -> T) -> T {
    struct Restore(Option<Listener>);
    impl Drop for Restore {
        fn drop(&mut self) {
            HOOK.replace(self.0.take());
        }
    }
    let tracker = RefCell::new(Tracker::default());
    let listener = Rc::new(move |update| {
        let event = match update {
            Update::Poll => None,
            update => tracker.borrow_mut().update(update),
        };
        hook(event.as_ref())
    });
    let _scope = Restore(HOOK.replace(Some(listener)));
    work()
}

fn emit(update: Update) -> Result<()> {
    // Drop the TLS borrow before running user code so observers may nest.
    let hook = HOOK.with_borrow(Clone::clone);
    ensure!(hook.is_none_or(|f| f(update)), error::CANCEL.failure());
    Ok(())
}
pub(crate) fn write_total(bytes: usize) -> Result<()> {
    emit(Update::WriteTotal(bytes))
}
pub(crate) fn begin(bytes: usize, write: bool, readback: bool) -> Result<()> {
    emit(Update::Begin {
        bytes,
        write,
        readback,
    })
}
pub(crate) fn write_frame(sent: usize, compressed: usize, image_bytes: usize) -> Result<()> {
    // Compressed frames have no exact raw-byte boundary. Only the percentage
    // uses this estimate. The last frame waits for the interval's finish ACK.
    if sent < compressed {
        let interval_bytes = (sent as u64 * image_bytes as u64 / compressed as u64) as usize;
        emit(Update::WriteFrame { interval_bytes })?;
    }
    Ok(())
}
pub(crate) fn stage(name: &'static str, confirmed: usize) -> Result<()> {
    emit(Update::Stage(name, confirmed))
}
pub(crate) fn retry() -> Result<()> {
    emit(Update::Retry)
}
pub(crate) fn poll() -> Result<()> {
    emit(Update::Poll)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_keeps_frame_progress_without_confirming_the_interval_twice() {
        let mut t = Tracker::default();
        t.update(Update::Begin {
            bytes: 1000,
            write: true,
            readback: false,
        });
        t.update(Update::Stage("write", 0));
        let first = t
            .update(Update::WriteFrame {
                interval_bytes: 250,
            })
            .unwrap();
        assert_eq!(
            (first.percent, first.stage_bytes, first.completed_bytes),
            (21, 0, 0)
        );
        assert!(t
            .update(Update::WriteFrame {
                interval_bytes: 251
            })
            .is_none());
        assert_eq!(t.update(Update::Retry).unwrap().percent, 21);
        assert!(t
            .update(Update::WriteFrame {
                interval_bytes: 100
            })
            .is_none());
        assert!(t
            .update(Update::WriteFrame {
                interval_bytes: 250
            })
            .is_none());
        assert_eq!(t.update(Update::Stage("write", 1000)).unwrap().percent, 85);
        assert_eq!(t.update(Update::Stage("verify", 0)).unwrap().percent, 85);
        assert_eq!(t.update(Update::Stage("verify", 1000)).unwrap().percent, 99);
    }

    #[test]
    fn verification_has_no_write_weight_when_no_writes_are_needed() {
        for write in [false, true] {
            let mut t = Tracker::default();
            t.update(Update::Begin {
                bytes: 4096,
                write,
                readback: false,
            });
            if write {
                t.update(Update::WriteTotal(0));
            }
            let event = t.update(Update::Stage("verify", 2048)).unwrap();
            assert_eq!((event.percent, event.completed_bytes), (50, 0));
        }
    }

    #[test]
    fn max_image_percent_fits_wasm32_and_stays_below_completion_until_reset() {
        let mut t = Tracker::default();
        let bytes = 32 * 1024 * 1024;
        t.update(Update::Begin {
            bytes,
            write: true,
            readback: true,
        });
        for (phase, expected) in [("write", 46), ("verify", 53), ("readback", 99)] {
            assert_eq!(
                t.update(Update::Stage(phase, bytes)).unwrap().percent,
                expected
            );
        }
        assert_eq!(t.update(Update::Stage("reset", 0)).unwrap().percent, 99);
        assert_eq!(t.update(Update::Stage("done", 0)).unwrap().percent, 100);
    }
}
