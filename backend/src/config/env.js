import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

// Load backend/.env relative to this file so startup works from any cwd.
const envPath = fileURLToPath(new URL("../../.env", import.meta.url));
const result = dotenv.config({ path: envPath });

if (result.error) {
  throw new Error(
    `Unable to load backend environment file: ${result.error.message}`
  );
}
