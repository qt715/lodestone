MEMORY
{
  /* Vendor IAP bootloader checks "AT32F405 8KMKB  " at 0x08005000 before jumping to 0x08005200. */
  APP_HDR (r)  : ORIGIN = 0x08005000, LENGTH = 512
  /* 131.5 KiB app code slot; 0x08026000..0x08027FFF (8 KiB) reserved for Rust NVM; stock settings/cal untouched. */
  FLASH   (rx) : ORIGIN = 0x08005200, LENGTH = 0x20E00
  RAM     (rwx): ORIGIN = 0x20000000, LENGTH = 96K
}

SECTIONS
{
  .app_header : ALIGN(4)
  {
    KEEP(*(.app_header));
    . = ALIGN(4);
  } > APP_HDR
}
