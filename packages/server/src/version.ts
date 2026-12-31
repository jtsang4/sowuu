declare const __SOWUU_VERSION__: string | undefined;

/** Replaced when the command line, the desktop app, and the image are built. */
export const VERSION: string = typeof __SOWUU_VERSION__ === "string" ? __SOWUU_VERSION__ : "0.0.0";
