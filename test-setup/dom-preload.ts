import { GlobalWindow } from "happy-dom";

const globalWindow = new GlobalWindow();
/* eslint-disable @typescript-eslint/no-explicit-any -- globalThis has no DOM types here */
(globalThis as any).window = globalWindow;
(globalThis as any).document = globalWindow.document;
(globalThis as any).HTMLElement = globalWindow.HTMLElement;
(globalThis as any).Node = globalWindow.Node;
/* eslint-enable @typescript-eslint/no-explicit-any */
