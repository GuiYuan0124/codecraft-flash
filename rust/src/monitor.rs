//! Per-call progress and cancellation. A metered stage advances only after the
//! device has acknowledged a write interval or a comparison has succeeded.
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

pub type Hook = Rc<dyn Fn(&str, usize, usize) -> bool>;
pub type Observer = Rc<dyn Fn(Option<&Progress>) -> bool>;

enum Update {
    Begin { bytes: usize, passes: usize },
    Stage(&'static str, usize),
    Retry,
    Poll,
}
type Listener = Rc<dyn Fn(Update) -> bool>;
thread_local! {static HOOK:RefCell<Option<Listener>>=const {RefCell::new(None)};}

#[derive(Default)]
struct Tracker {
    bytes: usize,
    passes: usize,
    written: usize,
    verified: usize,
    read: usize,
    retries: usize,
    phase: &'static str,
}
impl Tracker {
    fn update(&mut self, update: Update) -> Option<Progress> {
        let stage = match update {
            Update::Poll => return None,
            Update::Begin { bytes, passes } => {
                *self = Self {
                    bytes,
                    passes,
                    phase: "prepare",
                    ..Self::default()
                };
                self.phase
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
            "write" => (self.written, self.bytes),
            "verify" => (self.verified, self.bytes),
            "readback" => (self.read, self.bytes),
            _ => (0, 0),
        };
        let percent = if stage == "done" {
            100
        } else {
            let confirmed = (self.written + self.verified + self.read) as u64;
            (confirmed * 100 / (self.bytes * self.passes) as u64).min(99) as usize
        };
        Some(Progress {
            stage,
            completed_bytes: self.written,
            stage_bytes,
            total_bytes,
            percent,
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

/// Original stage/count observer retained for native consumers.
pub fn observe<T>(hook: Hook, work: impl FnOnce() -> T) -> T {
    observe_progress(
        Rc::new(move |e| match e {
            Some(p) => hook(p.stage, p.completed_bytes, p.retries),
            None => hook("", 0, 0),
        }),
        work,
    )
}

fn emit(update: Update) -> Result<()> {
    // Drop the TLS borrow before running user code so observers may nest.
    let hook = HOOK.with_borrow(Clone::clone);
    ensure!(hook.is_none_or(|f| f(update)), "operation cancelled");
    Ok(())
}
pub(crate) fn begin(bytes: usize, write: bool, readback: bool) -> Result<()> {
    emit(Update::Begin {
        bytes,
        passes: 1 + usize::from(write) + usize::from(readback),
    })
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
    fn max_image_percent_fits_wasm32_and_stays_below_completion_until_reset() {
        let mut t = Tracker::default();
        let bytes = 32 * 1024 * 1024;
        t.update(Update::Begin { bytes, passes: 3 });
        for (phase, expected) in [("write", 33), ("verify", 66), ("readback", 99)] {
            assert_eq!(
                t.update(Update::Stage(phase, bytes)).unwrap().percent,
                expected
            );
        }
        assert_eq!(t.update(Update::Stage("reset", 0)).unwrap().percent, 99);
        assert_eq!(t.update(Update::Stage("done", 0)).unwrap().percent, 100);
    }
}
