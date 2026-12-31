---
title: Skills workflow
description:
  The skills that each Patchmill phase uses, from triage to a ready pull
  request.
---

Each kernel phase loads one entry skill. The entry skill then reads its sibling
skills and supporting files from `.patchmill/skills/`. This page shows which
skills each phase uses and in what order. See
[Skills configuration](/guides/skills-configuration/) for how the pack is
installed, and [Agent workflow lifecycle](/reference/agent-workflow-lifecycle/)
for how merge gates connect the phases.

## Skill sources

| Prefix       | Source                                                      |
| ------------ | ----------------------------------------------------------- |
| `patchmill`  | Patchmill's own skills and supporting files                 |
| `sp`         | [Superpowers](https://github.com/obra/superpowers)          |
| `mp`         | [Matt Pocock skills](https://github.com/mattpocock/skills)  |
| `se`         | [SimpleEnglish](https://github.com/AminBlg/SimpleEnglish)   |
| `humanlayer` | [HumanLayer skills](https://github.com/humanlayer/skills)   |
| `anthropic`  | [Anthropic skills](https://github.com/anthropics/skills)    |
| `vercel`     | Vercel Web Interface Guidelines, pinned as a reference file |

## Where the skills fit

The [factory floor](/getting-started/factory-floor/) shows the whole flow from
triage to a merged pull request. This page zooms in on its triage, system design
office, and assembly line stations.

Legend: blue = kernel entry skill, green = Patchmill sibling skill, light green
dashed = supporting file inside a skill directory, grey = upstream skill, white
dashed = upstream step that Patchmill skips. Italic text marks when a skill
applies.

## Triage

```mermaid
flowchart LR
    classDef entry fill:#1f6feb,color:#fff,stroke:#1f6feb

    E["triage-envelope.md<br/>3 allowed labels"] --> T["patchmill:patchmill-issue-triage<br/>read-only"]:::entry
    T --> J["json: label, comment, blockedBy"]
    J --> K["Kernel applies label,<br/>posts comment, links blockers"]
```

Triage reads no sibling skills.

## Planning

The order below follows `patchmill-planning`. Stage `spec` stops after the spec
and its planning PR. Stage `plan` and stage `implementation` continue to the
plan.

```mermaid
flowchart TD
    classDef entry fill:#1f6feb,color:#fff,stroke:#1f6feb
    classDef pm fill:#2da44e,color:#fff,stroke:#2da44e
    classDef file fill:#dafbe1,color:#24292f,stroke:#2da44e,stroke-dasharray:4 2
    classDef up fill:#eaeef2,color:#24292f,stroke:#8c959f

    A["patchmill:patchmill-planning"]:::entry --> B["sp:brainstorming<br/>explore the issue, shape the spec"]:::up
    B --> C{"Changes architecture?"}
    C -- yes --> D["mp:domain-modeling<br/>glossary, contexts, ADRs"]:::up
    D --> E{"Changes modules,<br/>interfaces, seams?"}
    E -- yes --> F["mp:codebase-design<br/>+ DEEPENING.md"]:::up
    C -- no --> G
    E -- no --> G
    F --> G{"Frontend design applies?"}
    G -- yes --> H["anthropic:frontend-design<br/>docs/mockups/*.html"]:::up
    G -- no --> I
    H --> I["Write spec<br/>se:simple-english"]:::up
    I --> W{"System design page wanted?"}
    W -- yes --> J["patchmill:patchmill-system-design-page<br/>Build the system design page"]:::pm
    W -- no --> K
    J --> K{"Stage"}
    K -- spec --> PUB["Commit, push,<br/>spec planning PR"]
    K -- "plan / implementation" --> L["sp:writing-plans<br/>se:simple-english"]:::up
    L --> X{"System design page exists?"}
    X -- yes --> M["patchmill:patchmill-system-design-page<br/>Update the system design page"]:::pm
    X -- no --> N
    M --> N["Fresh reviewer<br/>patchmill:plan-review.md"]:::file
    N --> O["Record Plan review<br/>section in plan"]
    O --> PUB2["Commit, push;<br/>plan PR when the gate requires it"]
```

## Implementation

```mermaid
flowchart TD
    classDef entry fill:#1f6feb,color:#fff,stroke:#1f6feb
    classDef pm fill:#2da44e,color:#fff,stroke:#2da44e
    classDef file fill:#dafbe1,color:#24292f,stroke:#2da44e,stroke-dasharray:4 2
    classDef up fill:#eaeef2,color:#24292f,stroke:#8c959f
    classDef skip fill:#fff,color:#8c959f,stroke:#8c959f,stroke-dasharray:4 2

    A["patchmill:patchmill-implementation"]:::entry --> B{"Interactive per-task<br/>review requested?"}
    B -- no --> C["sp:executing-plans"]:::up
    B -- yes --> D["sp:subagent-driven-development"]:::up
    C --> E["patchmill:module-size<br/>focused modules"]:::pm
    D --> E
    E --> F{"Visible UI change?"}
    F -- yes --> G["patchmill:patchmill-visual-evidence<br/>committed screenshots"]:::pm
    F -- no --> H
    G --> H["Run project validation"]
    H --> I["Publish draft PR<br/>Refs #N"]
    I --> K{"Frontend review applies?"}
    K -- yes --> L["patchmill:patchmill-frontend-review<br/>+ vercel:web-interface-guidelines.md"]:::pm
    K -- no --> N
    L --> N["patchmill:pr-review-loop<br/>up to review.maxRounds rounds"]:::pm
    N --> O{"Loop fixes changed<br/>frontend files?"}
    O -- yes --> P["Bounded frontend passes<br/>at most one more loop run"]:::pm
    O -- no --> M
    P --> M["Checks, CI repair loop runs"]
    M --> Q{"Interactive run with<br/>open decisions?"}
    Q -- yes --> R["Ask the maintainer,<br/>make the chosen fixes"]
    Q -- no --> T{"Unattended run with an<br/>open Critical finding<br/>that needs a fix?"}
    T -- yes --> U["Needs Info,<br/>PR stays a draft"]
    T -- no --> S["Closes #N, ready PR"]
    R --> M
    C -.->|"final review and step skipped"| X["sp:finishing-a-development-branch<br/>+ sp:requesting-code-review"]:::skip
    X -.->|"replaced by"| N
```

## Human-only skills

`patchmill-plan`, `patchmill-label`, and `patchmill-cleanup` run only in a
human-controlled session. The kernel never loads them. See
[Interactive skills](/using-patchmill/interactive-skills/).
