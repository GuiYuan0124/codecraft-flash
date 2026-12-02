//! Per-operation diagnostic sink. Payloads are protocol metadata, never serial frames.
use serde::Serialize;
use std::{cell::RefCell, fmt, rc::Rc};

#[derive(Serialize)]
pub struct Diagnostic<'a> {
    pub level: &'static str,
    pub stage: &'static str,
    pub code: &'static str,
    pub message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<usize>,
}
pub type Sink = Rc<dyn Fn(&Diagnostic<'_>)>;
thread_local! { static SINK: RefCell<Option<Sink>> = const { RefCell::new(None) }; }

pub fn observe<T>(sink: Option<Sink>, work: impl FnOnce() -> T) -> T {
    struct Restore(Option<Sink>);
    impl Drop for Restore {
        fn drop(&mut self) {
            SINK.replace(self.0.take());
        }
    }
    let _guard = Restore(SINK.replace(sink));
    work()
}

pub(crate) fn stage(stage: &'static str, message: &'static str) {
    crate::error::stage(stage);
    if let Some(sink) = SINK.with_borrow(Clone::clone) {
        sink(&Diagnostic {
            level: "info",
            stage,
            code: "stage.started",
            message,
            address: None,
        });
    }
}

pub(crate) fn info(
    stage: &'static str,
    code: &'static str,
    address: Option<usize>,
    details: fmt::Arguments<'_>,
) {
    if let Some(sink) = SINK.with_borrow(Clone::clone) {
        sink(&Diagnostic {
            level: "info",
            stage,
            code,
            message: &details.to_string(),
            address,
        });
    }
}

pub(crate) fn retry(
    stage: &'static str,
    code: &'static str,
    address: Option<usize>,
    reason: fmt::Arguments<'_>,
) {
    if let Some(sink) = SINK.with_borrow(Clone::clone) {
        sink(&Diagnostic {
            level: "warn",
            stage,
            code,
            message: &reason.to_string(),
            address,
        });
    } else {
        eprintln!("{code} at {address:?}: {reason}");
    }
}
