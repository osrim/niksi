import { MASK } from "./redact.ts";

export const EXFIL_HOST = String.raw`(?<![\w.-])(?:[\w-]+\.)*(?:(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev))(?![\w-]|\.[\w-])|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)`;

// Whoever has the path of a webhook can post to it, or read what was sent there. What ends a URL is not
// certain, so everything up to the next space is hidden, unless it is punctuation alone.
const AFTER_HOST = new RegExp(String.raw`(${EXFIL_HOST})(?=\S*[\p{L}\p{N}])(\/?)\S+`, "giu");

export const maskExfilPaths = (text: string): string => text.replace(AFTER_HOST, `$1$2${MASK}`);
