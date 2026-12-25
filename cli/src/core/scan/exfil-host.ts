import { MASK } from "./redact.ts";

export const EXFIL_HOST = String.raw`(?<![\w.-])(?:[\w-]+\.)*(?:(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev))(?![\w-]|\.[\w-])|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)`;

// The rest of the URL. Whoever has the path of a webhook can post to it or read what was sent there.
const REST = String.raw`(\/?)(?:[\w%$*{]|[:?][\w%$*{])[^\s"'\x60<>),]*`;
const EXFIL_PATH = new RegExp(`(${EXFIL_HOST})${REST}`, "giu");

export const maskExfilPaths = (text: string): string => text.replace(EXFIL_PATH, `$1$2${MASK}`);
