// Saves the open GitHub issues to issues.json. Long texts are cut.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const target = new URL("issues.json", import.meta.url);
const raw = JSON.parse(
  execFileSync(
    "gh",
    [
      "issue",
      "list",
      "--repo",
      "rochecompaan/patchmill",
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,title,labels,milestone,createdAt,body,comments,author",
    ],
    { maxBuffer: 1e9 },
  ),
);
const cut = (s, n) => {
  s = s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r/g, "")
    .trim();
  if (s.length <= n) return s;
  const p = s.lastIndexOf("\n\n", n);
  let t = s.slice(0, p > 200 ? p : n);
  if ((t.match(/^```/gm) || []).length % 2) t += "\n```";
  return t + "\n\n…";
};
const out = raw
  .map((i) => ({
    number: i.number,
    title: i.title,
    labels: i.labels.map((l) => l.name),
    milestone: i.milestone?.title ?? null,
    createdAt: i.createdAt,
    author: i.author.login,
    body: cut(i.body, 1300),
    comments: i.comments.slice(-3).map((c) => ({
      author: c.author.login,
      at: c.createdAt,
      body: cut(c.body, 900),
    })),
  }))
  .sort((a, b) => b.number - a.number);
fs.writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(`${out.length} open issues`);
