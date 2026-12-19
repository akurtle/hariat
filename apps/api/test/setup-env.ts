// Load the repo-root .env so DB integration tests can reach the local database.
// Unit tests never read process.env: they build config explicitly via testConfig().
import { loadDotEnv } from "../src/config";

loadDotEnv();
