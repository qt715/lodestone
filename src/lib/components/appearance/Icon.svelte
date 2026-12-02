<script module lang="ts">
  /** 16×16 line icons drawn for Lodestone: 1.5 px strokes in currentColor, so they follow the text colour. */
  const ICONS = {
    logo: '<path d="M8 1.75 13.25 8 8 14.25 2.75 8Z"/><path d="M8 1.75v12.5" /><path d="M8 1.75 13.25 8 8 14.25Z" fill="currentColor" stroke="none"/>',
    performance:
      '<path d="M2.25 11.5a5.75 5.75 0 1 1 11.5 0"/><path d="m8 11.5 2.75-3.5"/><circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/>',
    advanced: '<path d="M8 1.75 14.25 5 8 8.25 1.75 5Z"/><path d="m1.75 8 6.25 3.25L14.25 8"/><path d="m1.75 11 6.25 3.25L14.25 11"/>',
    live: '<path d="M1.25 8.5h2.5l2-5.25 3.5 9.5 2-4.25h3.5"/>',
    calibration: '<circle cx="8" cy="8" r="5.25"/><path d="M8 .75v3.5M8 11.75v3.5M.75 8h3.5M11.75 8h3.5"/>',
    keymap:
      '<rect x="1.25" y="3.75" width="13.5" height="8.5" rx="1.75"/><path d="M4 6.75h.5M6.5 6.75h.5M9 6.75h.5M11.5 6.75h.5M5 9.5h6"/>',
    macros: '<path d="M1.75 3.75h8M1.75 7.25h8M1.75 10.75h4.5"/><path d="M10.25 9.25v5l4-2.5Z"/>',
    lighting: '<circle cx="6" cy="6.25" r="3.75"/><circle cx="10" cy="6.25" r="3.75"/><circle cx="8" cy="10" r="3.75"/>',
    settings:
      '<path d="M1.75 4.5h7M12.25 4.5h2M1.75 11.5h2M7.25 11.5h7"/><circle cx="10.5" cy="4.5" r="1.75"/><circle cx="5.5" cy="11.5" r="1.75"/>',
    appearance: '<circle cx="8" cy="8" r="6.25"/><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5Z" fill="currentColor" stroke="none"/>',
    power: '<path d="M8 1.5v6"/><path d="M4.75 3.9a5.25 5.25 0 1 0 6.5 0"/>',
    back: '<path d="M13.25 8H2.75M7 3.75 2.75 8 7 12.25"/>',
    check: '<path d="m3 8.5 3.25 3.25L13 5"/>',
    close: '<path d="m3.75 3.75 8.5 8.5M12.25 3.75l-8.5 8.5"/>',
    info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v4"/><circle cx="8" cy="4.9" r=".9" fill="currentColor" stroke="none"/>',
    success: '<circle cx="8" cy="8" r="6.25"/><path d="m5.25 8.25 1.9 1.9 3.6-3.9"/>',
    error: '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v4"/><circle cx="8" cy="11.1" r=".9" fill="currentColor" stroke="none"/>',
    download: '<path d="M8 1.75v8.5M4.25 6.5 8 10.25l3.75-3.75"/><path d="M2 11.25v2.25c0 .4.35.75.75.75h10.5c.4 0 .75-.35.75-.75v-2.25"/>',
    upload: '<path d="M8 10.25v-8.5M4.25 5.5 8 1.75l3.75 3.75"/><path d="M2 11.25v2.25c0 .4.35.75.75.75h10.5c.4 0 .75-.35.75-.75v-2.25"/>',
    reset: '<path d="M2.5 2.75v3.5H6"/><path d="M2.9 6.25A5.5 5.5 0 1 1 2.75 9.5"/>',
    system: '<rect x="1.25" y="2.25" width="13.5" height="9" rx="1.5"/><path d="M5.5 14.25h5M8 11.25v3"/>',
    sun: '<circle cx="8" cy="8" r="2.75"/><path d="M8 .75v1.5M8 13.75v1.5M.75 8h1.5M13.75 8h1.5M2.9 2.9l1.05 1.05M12.05 12.05l1.05 1.05M2.9 13.1l1.05-1.05M12.05 3.95l1.05-1.05"/>',
    moon: '<path d="M13.75 9.6A6 6 0 0 1 6.4 2.25a6 6 0 1 0 7.35 7.35Z"/>',
    usb: '<path d="M5.25 1.75h5.5v5h-5.5Z"/><path d="M4 6.75h8v3.5a4 4 0 0 1-8 0Z"/><path d="M8 14.25v1"/><path d="M7 3.75h.01M9 3.75h.01"/>',
  } as const;

  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  let { name, size = 16, label }: { name: IconName; size?: number; label?: string } = $props();
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1.5"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
>
  {@html ICONS[name]}
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
