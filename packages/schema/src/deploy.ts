/**
 * Which changed files make a deploy: the server's prod-branch puller (runtime prod-watch.ts) restarts only for them, and the
 * monitor's `deploy` key (server deploy-watch.ts) only counts them, so the two agree on "docs-only".
 */

/** A change that needs a restart to go live: anything but docs/, .github/ and top-level *.md; docs/manual.md is served by the server, so it counts. */
export function deployable(file: string): boolean {
  if (file === "docs/manual.md") return true;
  return !/^(docs\/|\.github\/|[^/]+\.md$)/.test(file);
}

/**
 * A change that needs a new desk image (packages/desk/Dockerfile, fly.desk.toml): the desk package itself and how the image is
 * built and pushed. Schema-only changes are left for the next desk change: the desk parses its brief tolerantly (DeskBrief), and a
 * schema edit lands most days, so counting it would push the image and recreate every idle desk on nearly every deploy.
 */
export function deskImageInput(file: string): boolean {
  return file.startsWith("packages/desk/") || file === "fly.desk.toml" || file === "scripts/fly-desk-image.sh";
}
