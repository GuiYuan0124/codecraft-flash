// ESP-IDF hardware acceptance fixture. Only synthetic values are used.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "cJSON.h"
#include "freertos/FreeRTOS.h"
#include "driver/usb_serial_jtag.h"
#include "esp_random.h"
#include "esp_check.h"
#include "nvs.h"
#include "nvs_flash.h"

static nvs_handle_t store;
static char boot_id[17];
static char line[8193];

static bool fields_valid(const cJSON *values) {
    const char *keys[] = {"api_token", "wifi_ssid", "wifi_password"};
    if (!cJSON_IsObject(values) || cJSON_GetArraySize(values) != 4) return false;
    for (unsigned i = 0; i < 3; i++) {
        const cJSON *field = cJSON_GetObjectItemCaseSensitive(values, keys[i]);
        if (!cJSON_IsString(field) || !*field->valuestring || strlen(field->valuestring) > 255) return false;
    }
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(values, "report_interval_s");
    return cJSON_IsNumber(n) && n->valuedouble >= 0 && n->valuedouble <= 2147483647 &&
           n->valuedouble == (double)n->valueint;
}

static void exchange(const cJSON *request) {
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(request, "id");
    const cJSON *op = cJSON_GetObjectItemCaseSensitive(request, "op");
    if (!cJSON_IsString(id) || !cJSON_IsString(op)) return;
    cJSON *reply = cJSON_CreateObject();
    if (!reply) return;
    cJSON_AddStringToObject(reply, "id", id->valuestring);
    bool ok = false;
    if (strcmp(op->valuestring, "config.info") == 0) {
        cJSON_AddStringToObject(reply, "protocol", "serial-json-v1");
        cJSON_AddStringToObject(reply, "app_id", "l2-sdk-acceptance");
        cJSON_AddNumberToObject(reply, "schema_version", 1);
        cJSON_AddStringToObject(reply, "boot_id", boot_id);
        ok = true;
    } else if (strcmp(op->valuestring, "config.set") == 0) {
        const cJSON *values = cJSON_GetObjectItemCaseSensitive(request, "values");
        if (fields_valid(values)) {
            char *raw = cJSON_PrintUnformatted(values);
            if (raw) {
                ok = nvs_set_str(store, "fields", raw) == ESP_OK && nvs_commit(store) == ESP_OK;
                cJSON_free(raw);
            }
        }
        cJSON_AddBoolToObject(reply, "saved", ok);
    } else if (strcmp(op->valuestring, "config.get") == 0) {
        size_t len = 0;
        if (nvs_get_str(store, "fields", NULL, &len) == ESP_OK && len <= sizeof(line)) {
            char *raw = malloc(len);
            if (raw && nvs_get_str(store, "fields", raw, &len) == ESP_OK) {
                cJSON *values = cJSON_Parse(raw);
                if (values) { cJSON_AddItemToObject(reply, "values", values); ok = true; }
            }
            free(raw);
        }
    }
    cJSON_AddBoolToObject(reply, "ok", ok);
    char *response = cJSON_PrintUnformatted(reply);
    if (response) {
        usb_serial_jtag_write_bytes(response, strlen(response), pdMS_TO_TICKS(2000));
        usb_serial_jtag_write_bytes("\n", 1, pdMS_TO_TICKS(2000));
        cJSON_free(response);
    }
    cJSON_Delete(reply);
}

void app_main(void) {
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(nvs_open("mcu_sdk_test", NVS_READWRITE, &store));
    snprintf(boot_id, sizeof(boot_id), "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    usb_serial_jtag_driver_config_t config = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    if (!usb_serial_jtag_is_driver_installed()) ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&config));
    size_t used = 0;
    bool overflow = false;
    for (;;) {
        uint8_t buf[128];
        int n = usb_serial_jtag_read_bytes(buf, sizeof(buf), pdMS_TO_TICKS(100));
        for (int i = 0; i < n; i++) {
            if (buf[i] == '\n') {
                line[used] = '\0';
                if (!overflow) {
                    cJSON *msg = cJSON_Parse(line);
                    if (msg) { exchange(msg); cJSON_Delete(msg); }
                }
                used = 0; overflow = false;
            } else if (used < sizeof(line)-1) line[used++] = (char)buf[i];
            else overflow = true;
        }
    }
}
