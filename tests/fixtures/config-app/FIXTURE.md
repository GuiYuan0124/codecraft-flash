# Wio Tracker L2 configuration fixture

The USB Serial/JTAG device application identifies itself as l2-sdk-acceptance and accepts config.info, config.set and config.get. It stores a single JSON record in the mcu_sdk_test NVS namespace and acknowledges writes only after nvs_commit succeeds. A new boot_id permits the host to prove a restart before reading the record. Use synthetic token, Wi-Fi and integer values for this fixture.

Create a private esp-idf/wio-tracker-l2 export of wifi_scan with codecraft new. Copy main.c, cJSON.c, cJSON.h, CMakeLists.txt and idf_component.yml from this fixture into the exported example's main directory. Activate ESP-IDF 6.0.2, then use codecraft lock-project --toolchain, verify-project and build-project for that export. Create the separate factory bundle with firmware plan --project, firmware merge and firmware verify --root pointing to the export. Keep this test image separate from full-flash timing runs with the original wifi_scan factory BIN.

The cJSON files are the unmodified cJSON sources from espressif/cjson 1.7.19~2, upstream IDF extra components commit 1387cec28a9b40654be7892114bd7d26fcd3869c. See LICENSE-cJSON.
