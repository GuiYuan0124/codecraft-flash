//! Narrow C ABI. Input spans are borrowed only for the synchronous call. Output strings
//! are owned by the library until mcu_string_free. Each WASM worker owns one instance.
use mcu_esptool::error::FlashError;
use mcu_esptool::monitor::{observe_progress, Observer};
use serde_json::json;

use std::{
    ffi::{c_char, CString},
    rc::Rc,
};
fn failure(detail: FlashError) -> serde_json::Value {
    json!({"failure":detail})
}

type DetailedProgress =
    extern "C" fn(usize, *const u8, usize, usize, usize, usize, usize, usize) -> i32;

type DiagnosticCallback = extern "C" fn(usize, *const u8, usize);

/// Execute with optional structured JSON diagnostics. Buffers are borrowed during the callback.
///
/// # Safety
/// Nonempty input spans and callback pointers must remain valid for the duration of
/// the synchronous call. Callbacks may only read their borrowed payload during invocation.
#[no_mangle]
pub unsafe extern "C" fn mcu_flash_run(
    req: *const u8,
    req_len: usize,
    img: *const u8,
    img_len: usize,
    ctx: usize,
    progress: Option<DetailedProgress>,
    log: Option<DiagnosticCallback>,
) -> *mut c_char {
    let observer: Observer = Rc::new(move |event| {
        progress.is_none_or(|f| match event {
            Some(p) => {
                f(
                    ctx,
                    p.stage.as_ptr(),
                    p.stage.len(),
                    p.completed_bytes,
                    p.stage_bytes,
                    p.total_bytes,
                    p.percent,
                    p.retries,
                ) != 0
            }
            None => f(ctx, std::ptr::null(), 0, 0, 0, 0, 0, 0) != 0,
        })
    });
    let sink = log.map(|callback| -> mcu_esptool::diagnostics::Sink {
        Rc::new(move |event| {
            if let Ok(bytes) = serde_json::to_vec(event) {
                callback(ctx, bytes.as_ptr(), bytes.len());
            }
        })
    });
    mcu_esptool::diagnostics::observe(sink, || unsafe {
        run(req, req_len, img, img_len, observer)
    })
}

unsafe fn run(
    req: *const u8,
    req_len: usize,
    img: *const u8,
    img_len: usize,
    observer: Observer,
) -> *mut c_char {
    let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if req.is_null()
            || req_len == 0
            || req_len > 1024 * 1024
            || img_len > 64 * 1024 * 1024
            || (img_len > 0 && img.is_null())
        {
            return failure(FlashError::invalid_request());
        }
        let req = unsafe { std::slice::from_raw_parts(req, req_len) };
        let bytes = if img_len == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(img, img_len) }
        };
        let result = observe_progress(observer, || mcu_esptool::sdk::dispatch(req, bytes));
        match result {
            Ok(v) => json!({"result":v}),
            Err(e) => failure(FlashError::classify(&e)),
        }
    }))
    .unwrap_or_else(|_| failure(FlashError::internal()));
    CString::new(run.to_string()).unwrap().into_raw()
}
/// Release a returned JSON envelope.
///
/// # Safety
/// The pointer must be null or an unfreed string returned by this library instance.
#[no_mangle]
pub unsafe extern "C" fn mcu_string_free(s: *mut c_char) {
    if !s.is_null() {
        drop(unsafe { CString::from_raw(s) });
    }
}
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    #[link(wasm_import_module = "mcu_serial")]
    extern "C" {
        fn diagnostic(ptr: *const u8, len: usize);
        fn progress(
            stage: *const u8,
            len: usize,
            written: usize,
            stage_bytes: usize,
            total: usize,
            percent: usize,
            retries: usize,
        );
    }
    extern "C" fn notify(
        _: usize,
        p: *const u8,
        len: usize,
        written: usize,
        stage_bytes: usize,
        total: usize,
        percent: usize,
        retries: usize,
    ) -> i32 {
        if len > 0 {
            unsafe { progress(p, len, written, stage_bytes, total, percent, retries) }
        };
        1
    }
    extern "C" fn log(_: usize, ptr: *const u8, len: usize) {
        unsafe { diagnostic(ptr, len) }
    }
    /// Execute a browser deployment with the imported progress callback.
    ///
    /// # Safety
    /// Both nonempty spans must refer to live allocations in this instance throughout the call.
    #[no_mangle]
    pub unsafe extern "C" fn mcu_web_run(
        req: *const u8,
        req_len: usize,
        img: *const u8,
        img_len: usize,
        logs: bool,
    ) -> *mut c_char {
        unsafe {
            super::mcu_flash_run(
                req,
                req_len,
                img,
                img_len,
                0,
                Some(notify),
                logs.then_some(log),
            )
        }
    }
    #[no_mangle]
    pub extern "C" fn mcu_alloc(len: usize) -> *mut u8 {
        Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
    }
    /// Free an input span allocated by this instance.
    ///
    /// # Safety
    /// Use the original pointer and exact allocation length, at most once.
    #[no_mangle]
    pub unsafe extern "C" fn mcu_free(p: *mut u8, len: usize) {
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, len)) });
    }
}
