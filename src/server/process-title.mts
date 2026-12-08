import { pluginVersion } from "./plugin-root.mjs";

// The name that every Prism process starts its title with, kept in this one place so a rename of the product changes it everywhere.
export const PROCESS_NAME = "prism";

/**
 * Names this process in the operating system's process lists as Prism, its role, any detail that tells it from its siblings, and the release.
 * On Linux and macOS the title takes the place of the whole command line in ps, top, and /proc/<pid>/cmdline, and Linux keeps only its first
 * 15 characters as the short name, so the role comes before the detail and the release. On Windows it only names a console window, which a
 * hidden Prism process has none of, so there the process stays node.exe.
 */
export function nameProcess(role: string, detail: string | null = null, version: string | null = pluginVersion()) {
  try {
    process.title = [PROCESS_NAME, role, detail, version].filter(Boolean).join(" ");
  } catch {
    // A title that the system refuses leaves the process as it was named, which changes nothing it does.
  }
}
