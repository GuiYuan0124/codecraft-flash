//! Qualified ROM/SPI definitions from esptool v5.7.0 (see go/assets/PROVENANCE.md).
use anyhow::{Context, Result};
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Silicon {
    pub name: String,
    pub id: u16,
    pub mac_reg: u32,
    pub spi_base: u32,
    pub usr: u32,
    pub usr2: u32,
    pub miso_len: u32,
    pub w0: u32,
}

impl Silicon {
    pub fn for_name(name: &str) -> Result<&'static Self> {
        static SPECS: OnceLock<Vec<Silicon>> = OnceLock::new();
        SPECS
            .get_or_init(|| {
                serde_json::from_str(include_str!("../../contracts/esp-chips.json"))
                    .expect("pinned chip definitions")
            })
            .iter()
            .find(|chip| chip.name == name)
            .context("unknown ESP silicon")
    }

    pub fn stub(&self, revision: u32) -> Result<&'static str> {
        macro_rules! asset {
            ($name:literal) => {
                include_str!(concat!("../stubs/", $name, ".json"))
            };
        }
        Ok(match self.name.as_str() {
            "ESP32" => asset!("esp32"),
            "ESP32-C2" => asset!("esp32c2"),
            "ESP32-C3" => asset!("esp32c3"),
            "ESP32-C5" => asset!("esp32c5"),
            "ESP32-C6" => asset!("esp32c6"),
            "ESP32-C61" => asset!("esp32c61"),
            "ESP32-H2" => asset!("esp32h2"),
            "ESP32-H21" => asset!("esp32h21"),
            "ESP32-H4" => asset!("esp32h4"),
            "ESP32-P4" if revision < 300 => asset!("esp32p4-rev1"),
            "ESP32-P4" => asset!("esp32p4"),
            "ESP32-S2" => asset!("esp32s2"),
            "ESP32-S3" => asset!("esp32s3"),
            "ESP32-S31" => asset!("esp32s31"),
            _ => anyhow::bail!("missing pinned ESP stub"),
        })
    }
}
