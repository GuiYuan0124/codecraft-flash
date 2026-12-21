//! Safe, stable errors at the native and WebAssembly SDK boundary.
use serde::Serialize;
use std::{cell::Cell, fmt, io};

#[derive(Debug, Clone, Copy)]
pub(crate) struct Kind(&'static str, &'static str);
pub(crate) const ARD_IMAGE: Kind = Kind(
    "arduino.image_invalid",
    "Invalid application image or address outside board application flash",
);
pub(crate) const ARD_CHIP: Kind = Kind(
    "arduino.identity_mismatch",
    "Expected Arduino MCU and compatible bootloader",
);
pub(crate) const ARD_RESELECT: Kind = Kind(
    "arduino.reselect",
    "Select the same Wio Terminal in bootloader mode",
);
const INTERNAL: Kind = Kind("core.internal", "Internal flash SDK error");
pub(crate) const INVALID_REQUEST: Kind = Kind("request.invalid", "Invalid SDK request");
pub(crate) const MANIFEST: Kind = Kind("manifest.invalid", "Invalid firmware deployment manifest");
/// 泛化镜像错误（Go/Web 缺文件、读失败等仍用此码）；Rust validate 用下方分码。
#[allow(dead_code)]
pub(crate) const IMAGE: Kind = Kind("image.invalid", "Invalid firmware image");
pub(crate) const IMAGE_SIZE: Kind = Kind("image.size_mismatch", "BIN size mismatch");
pub(crate) const IMAGE_SHA256: Kind = Kind("image.sha256_mismatch", "Firmware SHA-256 mismatch");
pub(crate) const IMAGE_FACTORY: Kind = Kind(
    "image.factory_layout_mismatch",
    "Expected a merged factory BIN with bootloader, partition table and application",
);
pub(crate) const INCOMPATIBLE: Kind = Kind(
    "image.incompatible",
    "Image is incompatible with detected flash capacity or silicon revision",
);
pub(crate) const UPGRADE_RANGES: Kind = Kind(
    "upgrade.invalid_ranges",
    "Invalid upgrade ranges or partition table",
);
pub(crate) const UPGRADE_TABLE: Kind = Kind(
    "upgrade.partition_mismatch",
    "The installed partition table differs from the upgrade image",
);
pub(crate) const CHIP: Kind = Kind("chip.mismatch", "ESP ROM chip ID mismatch");
/// 首次连接时 ROM SYNC 始终没有合法应答：设备未进入下载模式、不是 ESP 芯片，
/// 或板子不支持自动复位进 ROM。与写入中途的 transport.timeout 分开，调用方才能提示「未识别到设备」。
pub(crate) const NOT_DETECTED: Kind = Kind(
    "chip.not_detected",
    "No ESP ROM response; the device is not in download mode or is not a supported ESP device",
);
pub(crate) const PROTECTED: Kind = Kind("chip.protected", "Protected ESP chip");
pub(crate) const UNSUPPORTED: Kind = Kind(
    "chip.unsupported_revision",
    "ESP32-C2 ECO0 requires ROM-only flashing",
);
pub(crate) const IDENTITY: Kind = Kind(
    "chip.identity_changed",
    "Device identity changed during retry",
);
pub(crate) const CAPACITY: Kind = Kind("flash.capacity_mismatch", "Flash capacity mismatch");
pub(crate) const BRIDGE: Kind = Kind("transport.bridge_mismatch", "Serial bridge mismatch");
pub(crate) const PORT_OPEN: Kind = Kind(
    "transport.open_failed",
    "Could not open the selected serial port",
);
pub(crate) const IO: Kind = Kind("transport.io", "Serial input/output failed");
pub(crate) const TIMEOUT: Kind = Kind("transport.timeout", "Serial reply timed out");
pub(crate) const REJECTED: Kind = Kind("protocol.rejected", "Device rejected the command");
pub(crate) const CHECKSUM: Kind = Kind(
    "protocol.checksum_rejected",
    "Device rejected the transfer checksum",
);
pub(crate) const PROTOCOL: Kind = Kind("protocol.invalid_response", "Invalid device response");
pub(crate) const MD5: Kind = Kind("verify.md5_mismatch", "Device MD5 mismatch");
pub(crate) const BYTE_MISMATCH: Kind =
    Kind("readback.byte_mismatch", "Flash byte readback mismatch");
pub(crate) const STREAM_DIGEST: Kind =
    Kind("readback.digest_mismatch", "read stream digest mismatch");
pub(crate) const RESET: Kind = Kind("reset.failed", "Device reset failed");
pub(crate) const CONFIG_INPUT: Kind = Kind(
    "config.invalid",
    "Invalid configuration or missing configuration protocol",
);
pub(crate) const CONFIG_ID: Kind = Kind(
    "config.identity_mismatch",
    "Running application identity mismatch",
);
pub(crate) const CONFIG_SAVE: Kind = Kind(
    "config.persistence_failed",
    "Device did not confirm persistent storage",
);
pub(crate) const CONFIG_REBOOT: Kind = Kind(
    "config.reboot_unconfirmed",
    "Application reboot not observed",
);
pub(crate) const CONFIG_VERIFY: Kind = Kind(
    "config.readback_mismatch",
    "Persistent configuration mismatch",
);
pub(crate) const CANCEL: Kind = Kind("operation.cancelled", "Operation cancelled");

thread_local! { static STAGE: Cell<&'static str> = const { Cell::new("prepare") }; }
pub(crate) fn stage(name: &'static str) {
    STAGE.set(name);
}

/// Restore the caller's stage even when an SDK callback starts a nested operation.
pub(crate) fn scope<T>(run: impl FnOnce() -> anyhow::Result<T>) -> anyhow::Result<T> {
    struct Restore(&'static str);
    impl Drop for Restore {
        fn drop(&mut self) {
            stage(self.0);
        }
    }
    let _guard = Restore(STAGE.replace("prepare"));
    run().map_err(|e| {
        let failure = FlashError::classify(&e);
        e.context(failure)
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct FlashError {
    pub code: &'static str,
    pub stage: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleanup: Option<Box<FlashError>>,
}

pub(crate) fn at(error: anyhow::Error, address: usize) -> anyhow::Error {
    let failure = FlashError::classify(&error).at(address);
    error.context(failure)
}

/// 把首次 ROM 握手失败归为 chip.not_detected。
///
/// 只改「收不到 ROM 应答」（超时）和「收到的不是 ROM 帧」（协议错）两类；
/// 串口 IO 失败、取消等保持原码，避免把拔线、用户取消误报成「设备不支持」。
pub(crate) fn not_detected(error: anyhow::Error) -> anyhow::Error {
    let code = FlashError::classify(&error).code;
    if code == TIMEOUT.0 || code == PROTOCOL.0 {
        error.context(NOT_DETECTED.failure())
    } else {
        error
    }
}

pub(crate) fn cancelled(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<FlashError>()
        .is_some_and(|failure| failure.code == CANCEL.0)
}

impl Kind {
    pub(crate) fn failure(self) -> FlashError {
        self.failure_in(STAGE.get())
    }
    pub(crate) fn failure_in(self, stage: &'static str) -> FlashError {
        FlashError {
            code: self.0,
            stage,
            message: self.1.into(),
            address: None,
            cleanup: None,
        }
    }
}
impl FlashError {
    pub(crate) fn at(mut self, offset: usize) -> Self {
        if self.address.is_none() {
            self.address = Some(offset);
            self.message.push_str(&format!(" at {offset:#x}"));
        }
        self
    }
    pub(crate) fn and_reset(mut self, result: anyhow::Result<()>) -> Self {
        if result.is_err() {
            let mut secondary = RESET.failure();
            secondary.stage = "reset";
            self.cleanup = Some(Box::new(secondary));
        }
        self
    }
    pub fn classify(e: &anyhow::Error) -> Self {
        if let Some(f) = e.downcast_ref::<Self>() {
            return f.clone();
        }
        if let Some(io) = e.downcast_ref::<io::Error>() {
            return if io.kind() == io::ErrorKind::TimedOut {
                TIMEOUT
            } else {
                IO
            }
            .failure();
        }
        #[cfg(not(target_arch = "wasm32"))]
        if e.is::<serialport::Error>() {
            return IO.failure();
        }
        if e.is::<crate::wire::RejectedChecksum>() || e.is::<crate::wire::RamChecksum>() {
            return CHECKSUM.failure();
        }
        INTERNAL.failure()
    }
    pub fn invalid_request() -> Self {
        INVALID_REQUEST.failure()
    }
    pub fn internal() -> Self {
        INTERNAL.failure()
    }
}

impl fmt::Display for FlashError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for FlashError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nesting_keeps_stage_and_offset_of_each_primary_failure() {
        let outer = scope(|| -> anyhow::Result<()> {
            stage("write");
            let nested = scope(|| -> anyhow::Result<()> {
                stage("verify");
                Err(MD5
                    .failure()
                    .at(0)
                    .and_reset(Err(anyhow::anyhow!("private diagnostic")))
                    .into())
            })
            .unwrap_err();
            let f = FlashError::classify(&nested);
            assert_eq!(f.stage, "verify");
            assert_eq!(f.address, Some(0));
            assert_eq!(f.cleanup.as_ref().unwrap().code, "reset.failed");
            assert!(!serde_json::to_string(&f)
                .unwrap()
                .contains("private diagnostic"));
            Err(at(io::Error::other("private diagnostic").into(), 4096))
        })
        .unwrap_err();
        let f = FlashError::classify(&outer);
        assert_eq!(
            (f.code, f.stage, f.address),
            ("transport.io", "write", Some(4096))
        );
        assert!(!f.message.contains("private diagnostic"));
    }

    #[test]
    fn rom_sync_without_reply_is_not_detected_but_io_and_cancel_keep_their_codes() {
        stage("connect");
        for kind in [TIMEOUT, PROTOCOL] {
            let e = not_detected(anyhow::Error::new(kind.failure()).context("ROM sync"));
            let f = FlashError::classify(&e);
            assert_eq!((f.code, f.stage), ("chip.not_detected", "connect"));
        }
        let io = not_detected(io::Error::other("private diagnostic").into());
        assert_eq!(FlashError::classify(&io).code, "transport.io");
        let cancel = not_detected(CANCEL.failure().into());
        assert!(cancelled(&cancel));
        assert_eq!(FlashError::classify(&cancel).code, "operation.cancelled");
    }
}
