/**
 * Applies the environment the managed settings file implies (packages/shared/config.ts
 * `applyManagedEnv`) right after the project `.env` files, before any other module
 * reads process.env. Without a managed file it does nothing.
 */
import { applyManagedEnv } from "@plannotator/shared/config";

applyManagedEnv(process.env);
