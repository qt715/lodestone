import type { HidBackend } from './backend';
import { nativeHidBackend } from './native';
import { webHidBackend } from './webhid';

export const backend: HidBackend = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window ? nativeHidBackend : webHidBackend;
