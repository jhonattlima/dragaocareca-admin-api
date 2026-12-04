import { importPocketBaseGuild } from "../guild/import-pocketbase";
const args = process.argv.slice(2);
const values: Record<string, string> = {};
let apply = false;
for (let i = 0; i < args.length; i++) {
  const name = args[i]!;
  if (name === "--apply") {
    if (apply) throw new Error("Duplicate --apply");
    apply = true;
    continue;
  }
  if (
    ![
      "--source-db",
      "--source-storage",
      "--target-db",
      "--target-storage",
      "--expected-source-sha256",
      "--baseline-db",
      "--expected-baseline-sha256",
    ].includes(name) ||
    !args[i + 1] ||
    values[name]
  )
    throw new Error("Invalid import arguments");
  values[name] = args[++i]!;
}
for (const key of [
  "--source-db",
  "--source-storage",
  "--target-db",
  "--target-storage",
])
  if (!values[key]) throw new Error("Missing required argument: " + key);
try {
  console.log(
    JSON.stringify(
      importPocketBaseGuild({
        sourceDatabase: values["--source-db"]!,
        sourceStorage: values["--source-storage"]!,
        targetDatabase: values["--target-db"]!,
        targetStorage: values["--target-storage"]!,
        expectedSourceSha256: values["--expected-source-sha256"],
        baselineDatabase: values["--baseline-db"],
        expectedBaselineSha256: values["--expected-baseline-sha256"],
        apply,
      }),
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : "Guild import failed");
  process.exitCode = 1;
}
