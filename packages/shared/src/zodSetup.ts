/**
 * Loaded before anything else in this package. In the browser, never let the validation library
 * probe for eval: the site's content security policy forbids it, and the probe would log a
 * policy violation on every page.
 */
import { config } from "zod";

if (typeof (globalThis as { document?: unknown }).document !== "undefined") config({ jitless: true });
