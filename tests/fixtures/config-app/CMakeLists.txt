idf_component_register(SRCS "main.c" "cJSON.c" INCLUDE_DIRS "." REQUIRES bsp esp_driver_usb_serial_jtag nvs_flash esp_hw_support)
