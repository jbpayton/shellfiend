// noVNC has no types of its own. This is the part of it that the live view of an application uses.
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: { shared?: boolean });
    viewOnly: boolean; scaleViewport: boolean; background: string; focusOnClick: boolean;
    disconnect(): void; focus(): void;
  }
}
