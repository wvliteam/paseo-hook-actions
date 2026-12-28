import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Keep each export intact so an incompatible version can still be removed
// without preventing the host from opening the rest of the collection.
const version = z.object({
  name: z.string().trim().min(1),
  createdAt: z.number().int().nonnegative(),
  json: z.string(),
});

export const ruleVersions = defineSettings({
  id: "rule-versions",
  scope: "host",
  version: 1,
  schema: z.object({ versions: z.array(version).default([]) }),
});
