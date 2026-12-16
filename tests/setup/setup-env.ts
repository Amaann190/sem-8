// Runs in every test worker before test files import the app.
import { assertLocalDatabaseUrl, getTestDatabaseUrl, testDbEnv } from "./test-env";

const url = getTestDatabaseUrl();
assertLocalDatabaseUrl(url);
Object.assign(process.env, testDbEnv(url));
