//! One qualified port per operation. The wire protocol is shared across transports.
use crate::error;
use crate::plan::Profile;
use anyhow::{ensure, Context, Result};

#[cfg(not(target_arch = "wasm32"))]
pub(crate) type Port = Box<dyn serialport::SerialPort>;
#[cfg(target_arch = "wasm32")]
pub(crate) type Port = mcu_browser_port::Port;

pub(crate) fn open(path: &str, profile: &Profile, rate: u32) -> Result<(Port, (u16, u16))> {
    #[cfg(not(target_arch = "wasm32"))]
    let usb = serialport::available_ports()?
        .into_iter()
        .find(|p| p.port_name == path)
        .and_then(|p| match p.port_type {
            serialport::SerialPortType::UsbPort(u) => Some((u.vid, u.pid)),
            _ => None,
        })
        .unwrap_or_default();
    #[cfg(target_arch = "wasm32")]
    let usb = mcu_browser_port::usb();
    if let Some(u) = &profile.usb {
        ensure!(
            usb == (u.usb_vendor_id, u.usb_product_id),
            error::BRIDGE.failure()
        );
    }
    #[cfg(not(target_arch = "wasm32"))]
    let port = serialport::new(path, rate)
        .dtr_on_open(false)
        .timeout(std::time::Duration::from_millis(150))
        .open()
        .with_context(|| error::PORT_OPEN.failure())?;
    #[cfg(target_arch = "wasm32")]
    let port = {
        let _ = path;
        Port::open(rate).with_context(|| error::PORT_OPEN.failure())?
    };
    Ok((port, usb))
}
pub(crate) fn lines(port: &mut Port, d: bool, r: bool) -> Result<()> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        port.write_data_terminal_ready(d)?;
        port.write_request_to_send(r)?;
    }
    #[cfg(target_arch = "wasm32")]
    port.lines(d, r)?;
    Ok(())
}
