import { MASK } from "./redact.ts";

export const EXFIL_HOST = String.raw`(?<![\w.-])(?:[\w-]+\.)*(?:(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok(?:-free)?\.(?:io|app|dev))(?![\w-]|\.[\w-])|discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)`;

// From the first slash to the end of the URL. Whoever has the path of a webhook can post to it, or read
// what was sent there. Some hosts above already end inside the path.
const EXFIL_PATH = new RegExp(
  String.raw`(${EXFIL_HOST}(?::\d+)?(?:(?<=\/|bot)|[/?#]))[^\s"'\x60<>]+`,
  "giu",
);

export const maskExfilPaths = (text: string): string => text.replace(EXFIL_PATH, `$1${MASK}`);
