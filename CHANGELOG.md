# Changelog

## [1.5.1](https://github.com/rochecompaan/patchmill/compare/v1.5.0...v1.5.1) (2027-01-01)


### Bug Fixes

* **web:** run data: scripts of mockups in the viewer ([#598](https://github.com/rochecompaan/patchmill/issues/598)) ([6ad7bad](https://github.com/rochecompaan/patchmill/commit/6ad7badb42cda7fad4efefbd18e9410296c62612))

## [1.5.0](https://github.com/rochecompaan/patchmill/compare/v1.4.0...v1.5.0) (2026-12-31)


### Features

* **cli:** add helper commands for cost, Retro sources and status ([#546](https://github.com/rochecompaan/patchmill/issues/546)) ([04c9e16](https://github.com/rochecompaan/patchmill/commit/04c9e1620beb4d9a1809fa9c214eddc6fdc364a5))
* **console:** let the agent start an issue's run ([#568](https://github.com/rochecompaan/patchmill/issues/568)) ([87be958](https://github.com/rochecompaan/patchmill/commit/87be958dcc78d48177bc788440f0a4a067020949))
* **control-plane:** add assignments and the patchmill run runner loop ([#524](https://github.com/rochecompaan/patchmill/issues/524)) ([0f11a56](https://github.com/rochecompaan/patchmill/commit/0f11a56d414c23318294dfd3ca516c9c708d8dbb))
* **kernel:** rank issues with a selection hook ([#574](https://github.com/rochecompaan/patchmill/issues/574)) ([070b371](https://github.com/rochecompaan/patchmill/commit/070b37161b389fcbccbc4dbff65557882aa9eafa))
* **kernel:** wait for the provider quota reset and continue the session ([#581](https://github.com/rochecompaan/patchmill/issues/581)) ([0075103](https://github.com/rochecompaan/patchmill/commit/00751038d91dc1bd0e66dc13b4ef99a60aa5b551))
* **ledger:** add the Event ledger interface and the clone-local backend ([#519](https://github.com/rochecompaan/patchmill/issues/519)) ([1fd5e2e](https://github.com/rochecompaan/patchmill/commit/1fd5e2e34d20fd4fcd031ea04eb4b77df5547311))
* **planning:** give every issue a design page ([#566](https://github.com/rochecompaan/patchmill/issues/566)) ([f03506e](https://github.com/rochecompaan/patchmill/commit/f03506e87ff525cd43f233db1951a64016c2a36b))
* **planning:** make the system design page optional ([#585](https://github.com/rochecompaan/patchmill/issues/585)) ([5b05691](https://github.com/rochecompaan/patchmill/commit/5b0569117e9b7671d545ff4ccd65583834a58e74))
* **pr-review-loop:** write findings for a reader who has not seen the review ([6785230](https://github.com/rochecompaan/patchmill/commit/6785230b41d3e4b29632a539e0eb5e419e893932))
* **review:** ask only about findings that need a decision ([#575](https://github.com/rochecompaan/patchmill/issues/575)) ([00c58b1](https://github.com/rochecompaan/patchmill/commit/00c58b147668fde898cb8ce4b02b367f56d66674))
* **run-once:** choose spec and plan approval per issue ([#557](https://github.com/rochecompaan/patchmill/issues/557)) ([4cb011b](https://github.com/rochecompaan/patchmill/commit/4cb011ba3d687667ae02a6dcdca70973a07a6d97))
* **usage:** record Pi usage in the Event ledger ([#531](https://github.com/rochecompaan/patchmill/issues/531)) ([579ff68](https://github.com/rochecompaan/patchmill/commit/579ff68bd60407cd6b00823ca3666aeeba6a988d))
* **web:** add a rows view and easier board scrolling ([#560](https://github.com/rochecompaan/patchmill/issues/560)) ([599c250](https://github.com/rochecompaan/patchmill/commit/599c250369a42168cce566c74abb9dc2af00efba))
* **web:** enlarge the robot in the serve favicon ([aa750ce](https://github.com/rochecompaan/patchmill/commit/aa750ce3dca350df0eb258fba39a26bb94cc56ee))
* **web:** notify the maintainer when an agent is waiting ([#537](https://github.com/rochecompaan/patchmill/issues/537)) ([4129d1c](https://github.com/rochecompaan/patchmill/commit/4129d1cc7ddc2709e8406fc9facdbddc8ba682d8))
* **web:** open issues at the latest message under a one-line header ([#563](https://github.com/rochecompaan/patchmill/issues/563)) ([b1aa63f](https://github.com/rochecompaan/patchmill/commit/b1aa63fd788ac5046c86903ecfcd0093274436c1))
* **web:** read issues and comments in a side panel ([#570](https://github.com/rochecompaan/patchmill/issues/570)) ([974b986](https://github.com/rochecompaan/patchmill/commit/974b986b6cf95d50476cfb2c54a3d9f0cda39a49))
* **web:** serve issue text and comments ([#565](https://github.com/rochecompaan/patchmill/issues/565)) ([9ae6ecc](https://github.com/rochecompaan/patchmill/commit/9ae6ecc7ad78898858de739ef65aad6b3c990ff8))
* **web:** serve the board at a public origin behind a TLS proxy ([#532](https://github.com/rochecompaan/patchmill/issues/532)) ([f801c19](https://github.com/rochecompaan/patchmill/commit/f801c198d92d0712b4e0488d660c4f5892fa4e3a))
* **web:** show labels in their host colours ([#558](https://github.com/rochecompaan/patchmill/issues/558)) ([50efe8d](https://github.com/rochecompaan/patchmill/commit/50efe8dd87c7f3490345646c7d87532b640f5dda))
* **workflow-scripts:** ship shared workflow scripts for forge actions ([#545](https://github.com/rochecompaan/patchmill/issues/545)) ([b585fda](https://github.com/rochecompaan/patchmill/commit/b585fda135f411cbe31e5b24aee7faad4b8b5151))
* **workflow:** add the generic workflow engine ([#576](https://github.com/rochecompaan/patchmill/issues/576)) ([60aff05](https://github.com/rochecompaan/patchmill/commit/60aff058cf44efa3dcbe2e5f2cc9377267f501db))


### Bug Fixes

* **console:** show the Guidance wait to the Console agent ([#525](https://github.com/rochecompaan/patchmill/issues/525)) ([b00946f](https://github.com/rochecompaan/patchmill/commit/b00946fc17d35a5da2de2f076f53a72e6a26c5f0))
* **git:** ignore the Nix result symlink ([#517](https://github.com/rochecompaan/patchmill/issues/517)) ([a6167b5](https://github.com/rochecompaan/patchmill/commit/a6167b5cd8697d4ee5b2ecddfc24002b7d5cd183))
* **kernel:** treat EPERM as a gone process group and fix macOS test failures ([#552](https://github.com/rochecompaan/patchmill/issues/552)) ([795780a](https://github.com/rochecompaan/patchmill/commit/795780a4a6a20d93dd5761857df7e1cbb9a1c4d0))
* **ledger:** let clone-local appends wait for the write lock ([#540](https://github.com/rochecompaan/patchmill/issues/540)) ([5ec04de](https://github.com/rochecompaan/patchmill/commit/5ec04de45ad8983891a7dfc73fac3d3b0b4b434c))
* **planning:** show only the design that matches the current spec ([#571](https://github.com/rochecompaan/patchmill/issues/571)) ([630e8a8](https://github.com/rochecompaan/patchmill/commit/630e8a833bd16fee3ae5d4e171050814a64ea3fe))
* **run-once:** stop a dry run cancelled during selection (R5-1) ([#554](https://github.com/rochecompaan/patchmill/issues/554)) ([552dbab](https://github.com/rochecompaan/patchmill/commit/552dbab5c3ff09fdffb80812320daa8d70bfa614))
* **scripts:** scope Superpowers notice check to wrappers section ([9403b30](https://github.com/rochecompaan/patchmill/commit/9403b30c26e3f45ac17a30986387d5c883a7e34f))
* **site:** update js-yaml to clear the high-severity audit ([#586](https://github.com/rochecompaan/patchmill/issues/586)) ([6c3b617](https://github.com/rochecompaan/patchmill/commit/6c3b617b93c66610423733a7a34ad64fa802d478))
* **site:** update lockfile to clear high-severity parse5 audit ([45c6823](https://github.com/rochecompaan/patchmill/commit/45c68237859f6aacf78b0e2d484dedd8458f7cbc))
* **site:** use patched domutils for css-select ([8a88bca](https://github.com/rochecompaan/patchmill/commit/8a88bca11dad3a8ba5df32b424939782da0b2896))
* **skills:** use the configured reviewer model in reviewer dispatches ([#518](https://github.com/rochecompaan/patchmill/issues/518)) ([e6ba10b](https://github.com/rochecompaan/patchmill/commit/e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a))
* **subagents:** adopt the pi-subagents 0.91.0 tool split ([#561](https://github.com/rochecompaan/patchmill/issues/561)) ([363a8bf](https://github.com/rochecompaan/patchmill/commit/363a8bf46f1d4dff8063b553edd5fd76e8fb7851))
* **web:** handle links and nested quotes near hidden comments ([#569](https://github.com/rochecompaan/patchmill/issues/569)) ([ee35ee6](https://github.com/rochecompaan/patchmill/commit/ee35ee63dca2fee29d67056b509d04172753a665))
* **web:** support Mermaid 13 in the renderer frame ([c128d4a](https://github.com/rochecompaan/patchmill/commit/c128d4a03338ceb3a80b94d9f81f7eb63ff169af))


### Performance Improvements

* **selection:** speed up issue selection and show its progress ([#553](https://github.com/rochecompaan/patchmill/issues/553)) ([4ded7f2](https://github.com/rochecompaan/patchmill/commit/4ded7f2ca86ba7874cd3f04f06e65a2dc4f6a82a))

## [1.4.0](https://github.com/rochecompaan/patchmill/compare/v1.3.0...v1.4.0) (2026-12-08)


### Features

* **control-plane:** add the control-plane store, issue copy, and workflow backend to patchmill serve ([#470](https://github.com/rochecompaan/patchmill/issues/470)) ([79268ff](https://github.com/rochecompaan/patchmill/commit/79268ff655925bcfa651d3488eec747c31e4e8c9))
* **control-plane:** add the leased triage lock ([#492](https://github.com/rochecompaan/patchmill/issues/492)) ([5754c61](https://github.com/rochecompaan/patchmill/commit/5754c61997309b175c21679d4e21c2c1a0c917b8))
* **kernel:** optional draft planning and implementation pull requests ([#469](https://github.com/rochecompaan/patchmill/issues/469)) ([21c62c9](https://github.com/rochecompaan/patchmill/commit/21c62c93c4e8574fee6518e1df584e67deeb48d5))
* **kernel:** run a setup hook in new issue worktrees ([#511](https://github.com/rochecompaan/patchmill/issues/511)) ([bf894c5](https://github.com/rochecompaan/patchmill/commit/bf894c5b21d6be9d73e5d2a70663d9be68de1819))
* **kernel:** show a liveness line while a phase session runs ([#456](https://github.com/rochecompaan/patchmill/issues/456)) ([708c7ee](https://github.com/rochecompaan/patchmill/commit/708c7eef3ea3eed0e61684d4fd08166d394bcaad))
* **scripts:** add skills:sync and a CI check for the installed skill pack ([#507](https://github.com/rochecompaan/patchmill/issues/507)) ([bb116e2](https://github.com/rochecompaan/patchmill/commit/bb116e29efce412da8ad9b6eeee2edd8ed0f10ce))
* **skills:** add patchmill-spec-explainer ([2fedc52](https://github.com/rochecompaan/patchmill/commit/2fedc52b3241e63b609a6da82447f974d9a9b6ef))
* **skills:** review implementation with pr-review-loop ([#506](https://github.com/rochecompaan/patchmill/issues/506)) ([61a7100](https://github.com/rochecompaan/patchmill/commit/61a7100c816d454e73c5fb7fa513dbf731c068b1))
* **web:** per-project favicon color and page title ([#487](https://github.com/rochecompaan/patchmill/issues/487)) ([4f07e71](https://github.com/rochecompaan/patchmill/commit/4f07e712f714378cc72dc63dc4c752f62706d247))
* **web:** render agent responses as Markdown in the issue thread ([#475](https://github.com/rochecompaan/patchmill/issues/475)) ([9c9312d](https://github.com/rochecompaan/patchmill/commit/9c9312d3e2b695f45a8d6a48d05e7bbef305a558))
* **web:** render Mermaid diagrams in specs and plans ([#477](https://github.com/rochecompaan/patchmill/issues/477)) ([af4d311](https://github.com/rochecompaan/patchmill/commit/af4d311126c96e2888c36e22e0cbc1cd16438aed))
* **web:** show the reached and stopped phase of a stopped run ([#490](https://github.com/rochecompaan/patchmill/issues/490)) ([5f31031](https://github.com/rochecompaan/patchmill/commit/5f310314fce27aa40d2d49c4ff48e76cf6cdef33))
* **workflow:** Offer the spec explainer during Planning, and run it on labelled unattended runs ([#479](https://github.com/rochecompaan/patchmill/issues/479)) ([f8c8a4f](https://github.com/rochecompaan/patchmill/commit/f8c8a4fcde08f65ee1d55432c85a33a5bf822e33))


### Bug Fixes

* **ci:** repair the Pi and Superpowers dependency upgrades ([4ef5be4](https://github.com/rochecompaan/patchmill/commit/4ef5be42ac0b36d8a27a8babe3562e7330c0be6f))
* **console:** start the implementation worker with fresh context ([#486](https://github.com/rochecompaan/patchmill/issues/486)) ([a531953](https://github.com/rochecompaan/patchmill/commit/a531953bfd96d84d7811b16562b1e2ab57a44ec6))
* **kernel:** ask agents for readable Markdown in posted comments ([b9d70c9](https://github.com/rochecompaan/patchmill/commit/b9d70c95d585d6791cc88edb74f4ef0ac4256e10))
* **kernel:** keep absolute local paths out of issue comments ([#504](https://github.com/rochecompaan/patchmill/issues/504)) ([119d2f0](https://github.com/rochecompaan/patchmill/commit/119d2f054c1ff067978f09f58838b5b2cf756a00))
* **kernel:** load the envelope templates once, with the code ([#493](https://github.com/rochecompaan/patchmill/issues/493)) ([ecf6af9](https://github.com/rochecompaan/patchmill/commit/ecf6af949608b8aa55474087c8464b2e9f8b2d08))
* **planning:** keep the body hash stable when the review record is added ([#508](https://github.com/rochecompaan/patchmill/issues/508)) ([6071b4b](https://github.com/rochecompaan/patchmill/commit/6071b4bec4d975648dac1deb1c91b43a19ff8429))
* **release:** quote the release-notes skill description ([c6241dc](https://github.com/rochecompaan/patchmill/commit/c6241dc8a55f97b3cffb92452cb8d7a492731acf))

## [1.3.0](https://github.com/rochecompaan/patchmill/compare/v1.2.0...v1.3.0) (2026-11-29)


### Features

* **kernel:** rank eligible issues with a Selection skill ([#452](https://github.com/rochecompaan/patchmill/issues/452)) ([a6bfbdb](https://github.com/rochecompaan/patchmill/commit/a6bfbdb255ec9feebfe50f073ebe2e68b05fb14f))
* **kernel:** recover stalled implementation sessions and block after repeated stalls ([#319](https://github.com/rochecompaan/patchmill/issues/319)) ([#427](https://github.com/rochecompaan/patchmill/issues/427)) ([357220c](https://github.com/rochecompaan/patchmill/commit/357220c982d27c8558678675e2297c01adecd39a))
* **kernel:** replace wall-clock session and subagent timeouts with progress-based limits ([#371](https://github.com/rochecompaan/patchmill/issues/371)) ([#429](https://github.com/rochecompaan/patchmill/issues/429)) ([e7f87a2](https://github.com/rochecompaan/patchmill/commit/e7f87a2a2fa4a76edb5f2c26065b69a6034ddad7))
* **kernel:** run a Retro at the end of each Issue run ([#437](https://github.com/rochecompaan/patchmill/issues/437)) ([98bcf4e](https://github.com/rochecompaan/patchmill/commit/98bcf4eac0be8cbf6dbd029bdc9a6d284481c2b0))


### Bug Fixes

* **ci:** link older release notes when an upgrade PR body is too long ([879a7a0](https://github.com/rochecompaan/patchmill/commit/879a7a0feb95d8128007c4cbf1de450f11f30020))
* **ci:** repair the pi-subagents and Superpowers dependency upgrades ([a32eb71](https://github.com/rochecompaan/patchmill/commit/a32eb71b22e14d40e3b63a63427589ce57799415))
* **forgejo:** find merged pull requests after the head branch is deleted ([#443](https://github.com/rochecompaan/patchmill/issues/443)) ([ff5af41](https://github.com/rochecompaan/patchmill/commit/ff5af4144e5f160a4e366330f5bf0b654efeb2fd))
* **kernel:** attribute subagent usage to models and flag unpriced usage ([#376](https://github.com/rochecompaan/patchmill/issues/376)) ([#423](https://github.com/rochecompaan/patchmill/issues/423)) ([f5c73d0](https://github.com/rochecompaan/patchmill/commit/f5c73d0dafca351c5ed8c4037d3965da58720f44))
* **kernel:** skip issues that wait on an open planning pull request ([#428](https://github.com/rochecompaan/patchmill/issues/428)) ([040c760](https://github.com/rochecompaan/patchmill/commit/040c7604cbe2dbfffee45ec9cd9192d239a57420))
* **kernel:** triage skips issues with a Linked pull request ([#382](https://github.com/rochecompaan/patchmill/issues/382)) ([#444](https://github.com/rochecompaan/patchmill/issues/444)) ([0b4351d](https://github.com/rochecompaan/patchmill/commit/0b4351dcb04a11155ce1c1ba67084f41559bb2bf))

## [1.2.0](https://github.com/rochecompaan/patchmill/compare/v1.1.0...v1.2.0) (2026-11-24)


### Features

* **console:** Keep the issue visible and say what to do next after an Interactive Issue run ([#406](https://github.com/rochecompaan/patchmill/issues/406)) ([#414](https://github.com/rochecompaan/patchmill/issues/414)) ([360c592](https://github.com/rochecompaan/patchmill/commit/360c5921e164c89023a5d03642cf6dbbd99afbce))
* **init:** let the managed reviewer run validation commands ([#229](https://github.com/rochecompaan/patchmill/issues/229)) ([#418](https://github.com/rochecompaan/patchmill/issues/418)) ([9e93b60](https://github.com/rochecompaan/patchmill/commit/9e93b60b4b670b6593e1cc54cfae4db5af818fc7))
* **kernel:** add a local patchmill run loop for one runner per clone ([#403](https://github.com/rochecompaan/patchmill/issues/403)) ([12f871a](https://github.com/rochecompaan/patchmill/commit/12f871afd84725007a81cd629cae8e5ac6182444))
* **kernel:** prepare the kernel for control-plane mode ([#400](https://github.com/rochecompaan/patchmill/issues/400)) ([f7de8e6](https://github.com/rochecompaan/patchmill/commit/f7de8e60f13fa9906dab708862299d5b57145ccd))
* **kernel:** resolve merge conflicts on open Patchmill pull requests in the run loop ([#416](https://github.com/rochecompaan/patchmill/issues/416)) ([18c77ee](https://github.com/rochecompaan/patchmill/commit/18c77ee0a6417e3596fa902894f1b90545bc5787))
* **pi:** give agent bash calls a default timeout and a cap ([#322](https://github.com/rochecompaan/patchmill/issues/322)) ([#422](https://github.com/rochecompaan/patchmill/issues/422)) ([1a8e71f](https://github.com/rochecompaan/patchmill/commit/1a8e71fb0c4e639856f39adff83852f35bd1a28c))


### Bug Fixes

* **host:** run Patchmill with GitHub App installation tokens ([#317](https://github.com/rochecompaan/patchmill/issues/317)) ([#419](https://github.com/rochecompaan/patchmill/issues/419)) ([13eb7c3](https://github.com/rochecompaan/patchmill/commit/13eb7c311fb1b29cef0c4906dfa2245ea06e9af4))
* **kernel:** fail a phase when Pi exits abnormally after a done result ([#408](https://github.com/rochecompaan/patchmill/issues/408)) ([b9a02cf](https://github.com/rochecompaan/patchmill/commit/b9a02cfea56a84bbb5d7c98ccbcbfc5cd768c444))
* **kernel:** recover when a phase worker ends without its result block ([#407](https://github.com/rochecompaan/patchmill/issues/407)) ([#413](https://github.com/rochecompaan/patchmill/issues/413)) ([9ef23e7](https://github.com/rochecompaan/patchmill/commit/9ef23e77d5ce102a9adffd37e73bf7fd5bca9d75))
* **kernel:** Surface Provider failures instead of leaving agents unresponsive ([#417](https://github.com/rochecompaan/patchmill/issues/417)) ([#421](https://github.com/rochecompaan/patchmill/issues/421)) ([d590dbb](https://github.com/rochecompaan/patchmill/commit/d590dbb75f2418c5b3219b54d32301814ec9f309))
* **skills:** workers wait for their own subagents before ending ([#388](https://github.com/rochecompaan/patchmill/issues/388)) ([#411](https://github.com/rochecompaan/patchmill/issues/411)) ([43c9824](https://github.com/rochecompaan/patchmill/commit/43c98248cdcb27896cd0d83f4803211b13b0e674))

## [1.1.0](https://github.com/rochecompaan/patchmill/compare/v1.0.0...v1.1.0) (2026-11-20)


### Features

* **console:** show current issue and run state in the Pi status bar ([#369](https://github.com/rochecompaan/patchmill/issues/369)) ([84fde05](https://github.com/rochecompaan/patchmill/commit/84fde05691d86960f344187f6382f40745f4bfb3))
* **kernel:** recognise slugged and legacy planning branches ([#390](https://github.com/rochecompaan/patchmill/issues/390)) ([26f4472](https://github.com/rochecompaan/patchmill/commit/26f4472d777d3cccda66a7472f9b2ae4cfb7bc3a))
* **kernel:** Run Pi in RPC mode in the run-once workflow ([#373](https://github.com/rochecompaan/patchmill/issues/373)) ([8f363d0](https://github.com/rochecompaan/patchmill/commit/8f363d0802381662fb739ed5bcd7e24875529ceb))
* **plan:** give sub-issue runs their parent spec ([#368](https://github.com/rochecompaan/patchmill/issues/368)) ([e9984a5](https://github.com/rochecompaan/patchmill/commit/e9984a5a35e629cbc55d3269361ba75ce2752f12))
* **planning:** add adversarial Planning review of specs and plans ([#387](https://github.com/rochecompaan/patchmill/issues/387)) ([e514ace](https://github.com/rochecompaan/patchmill/commit/e514ace781ec7c7e917ba914931f685203ea7b9a))
* **planning:** add conceptual show-me visualizations ([#366](https://github.com/rochecompaan/patchmill/issues/366)) ([e89d81f](https://github.com/rochecompaan/patchmill/commit/e89d81fe46f024ad9a5f84766ff4e6656ab30978))
* **skills:** add domain-aware planning and fresh architecture review ([#347](https://github.com/rochecompaan/patchmill/issues/347)) ([55b551e](https://github.com/rochecompaan/patchmill/commit/55b551e60ebaddc39fbae402e62db540f7e74325))
* **web:** add authenticated sample web server ([#349](https://github.com/rochecompaan/patchmill/issues/349)) ([e6d875b](https://github.com/rochecompaan/patchmill/commit/e6d875b86d80f87a3d797578c16128f4d594f204))
* **web:** run interactive Issue sessions from the web page ([#380](https://github.com/rochecompaan/patchmill/issues/380)) ([19d588e](https://github.com/rochecompaan/patchmill/commit/19d588e9033995a53c0f2b22da0b28da6076532b))
* **web:** Show an issue's spec, plan and mockups on the live web issue page ([#392](https://github.com/rochecompaan/patchmill/issues/392)) ([aed0898](https://github.com/rochecompaan/patchmill/commit/aed08980b846abf3aaaa89e13a0aa7910e58ed5a))
* **web:** show finished Issue run threads ([#365](https://github.com/rochecompaan/patchmill/issues/365)) ([d8ffd5d](https://github.com/rochecompaan/patchmill/commit/d8ffd5d248ef680c5cdcee876043a10efde4a157))
* **web:** show real issues on the board ([#355](https://github.com/rochecompaan/patchmill/issues/355)) ([7dbac52](https://github.com/rochecompaan/patchmill/commit/7dbac5292d49753be55e73189b66bfa1ba548192))
* **web:** show who is on a web issue page and who is typing ([#391](https://github.com/rochecompaan/patchmill/issues/391)) ([4a19f6f](https://github.com/rochecompaan/patchmill/commit/4a19f6f2545761b441286915761901d9e9c89878))
* **web:** stream live progress to the web issue page ([#370](https://github.com/rochecompaan/patchmill/issues/370)) ([39f01b2](https://github.com/rochecompaan/patchmill/commit/39f01b218c792ddafe9c21bb955f2c86e713910c))


### Bug Fixes

* **kernel:** restore cleanupHook and clean merged issues in every run mode ([#351](https://github.com/rochecompaan/patchmill/issues/351)) ([5892ab4](https://github.com/rochecompaan/patchmill/commit/5892ab4d3b9b8dd083ed0cafb69037e6966741a1))
* **web:** keep the scroll inside tool results across live updates ([#394](https://github.com/rochecompaan/patchmill/issues/394)) ([f35c3f2](https://github.com/rochecompaan/patchmill/commit/f35c3f2f27610b13054927b2f8d02ed85c18cc9e))
* **web:** make request IDs on plain-HTTP hosts ([#393](https://github.com/rochecompaan/patchmill/issues/393)) ([80af9c6](https://github.com/rochecompaan/patchmill/commit/80af9c67cb358a3bee9ab894aa2a391e44729a39))

## [1.0.0](https://github.com/rochecompaan/patchmill/compare/v0.20.0...v1.0.0) (2026-11-10)


### ⚠ BREAKING CHANGES

* replace workflow engine with skills-first kernel ([#329](https://github.com/rochecompaan/patchmill/issues/329))

### Features

* add opt-in local issue state mode ([#344](https://github.com/rochecompaan/patchmill/issues/344)) ([4633469](https://github.com/rochecompaan/patchmill/commit/46334693aaa708d96601f0739e96df682d8e821e))
* **console:** interactive issue runs ([#335](https://github.com/rochecompaan/patchmill/issues/335)) ([222dd65](https://github.com/rochecompaan/patchmill/commit/222dd6500ee22c057b6cd58df176e915b680a5b9))
* **deps:** update Superpowers to v6.4.2 ([#272](https://github.com/rochecompaan/patchmill/issues/272)) ([b3f8583](https://github.com/rochecompaan/patchmill/commit/b3f85835576b56e893e1df03d80d0220b2e1b9f7))
* **host:** implement Forgejo planning pull request adapter ([#215](https://github.com/rochecompaan/patchmill/issues/215)) ([6055479](https://github.com/rochecompaan/patchmill/commit/60554799e124830f83049eddcc2663eca78e9a41))
* **host:** implement GitHub planning pull request adapter ([#213](https://github.com/rochecompaan/patchmill/issues/213)) ([2981fd4](https://github.com/rochecompaan/patchmill/commit/2981fd45af0b38708905188a840712342a40bb2b))
* **planning:** add conditional frontend design and independent review ([#323](https://github.com/rochecompaan/patchmill/issues/323)) ([c570b3a](https://github.com/rochecompaan/patchmill/commit/c570b3a47449d745ee5f5b5d4be53bdbdd60c9d8))
* replace workflow engine with skills-first kernel ([#329](https://github.com/rochecompaan/patchmill/issues/329)) ([8e386ac](https://github.com/rochecompaan/patchmill/commit/8e386acda6e05594c83b519eff8b4333226f1dff))
* **run-once:** integrate planning phases and require implementation pull requests ([#220](https://github.com/rochecompaan/patchmill/issues/220)) ([9efb136](https://github.com/rochecompaan/patchmill/commit/9efb136dc284bf8bc0da4baddf77282d359668c5))
* **run-once:** make failure reasons actionable ([#261](https://github.com/rochecompaan/patchmill/issues/261)) ([a04640f](https://github.com/rochecompaan/patchmill/commit/a04640f4b5af280479b8b1d966e84fd2e4647a49))
* **run-once:** publish planning pull request phases ([#217](https://github.com/rochecompaan/patchmill/issues/217)) ([dc22d38](https://github.com/rochecompaan/patchmill/commit/dc22d38bae5fd70a4ed3e05385c23b2ab5b8b5ce))
* **run-once:** recover or reset blocked run-once runs ([#204](https://github.com/rochecompaan/patchmill/issues/204)) ([0b27041](https://github.com/rochecompaan/patchmill/commit/0b27041e69d9fe5bb1b86aaf8999468998722423))
* **run-once:** support concurrent explicit issue runs ([#295](https://github.com/rochecompaan/patchmill/issues/295)) ([520b181](https://github.com/rochecompaan/patchmill/commit/520b181b6f40455a5f4d78ca42f9326bed4d899c))
* **skills:** add simple-english to the recommended skill pack ([#274](https://github.com/rochecompaan/patchmill/issues/274)) ([516e0d6](https://github.com/rochecompaan/patchmill/commit/516e0d6ba48bb3e70850c5bbd790bd12510c4304))
* **skills:** default to inline execution with one final review ([#289](https://github.com/rochecompaan/patchmill/issues/289)) ([83846f0](https://github.com/rochecompaan/patchmill/commit/83846f0bcd0717e8c152da510bf6ed9255812bbc))
* **skills:** restore independent review and PR checks in implementation ([aa9227c](https://github.com/rochecompaan/patchmill/commit/aa9227c55bd3e9d283f96a655060f7605ae798b0))
* **skills:** restore patchmill skills update command ([47e7a95](https://github.com/rochecompaan/patchmill/commit/47e7a95bebbf63fa3ab2a71a44feb1e518142901))
* **triage:** use native issue dependencies for triage and runs ([#339](https://github.com/rochecompaan/patchmill/issues/339)) ([d939c0b](https://github.com/rochecompaan/patchmill/commit/d939c0be0be7adec5677f7737344ef4eac1f5944))
* **workflow:** Add durable planning state and pull request workspaces ([#216](https://github.com/rochecompaan/patchmill/issues/216)) ([7b4856f](https://github.com/rochecompaan/patchmill/commit/7b4856f22655afee463c9a44ea19cf2433117852))
* **workflow:** add non-invasive comment-backed issue state ([#279](https://github.com/rochecompaan/patchmill/issues/279)) ([961ab75](https://github.com/rochecompaan/patchmill/commit/961ab751abedd710d166a116a0d1af00feadd245))
* **workflow:** define provider-neutral planning pull request foundations ([#209](https://github.com/rochecompaan/patchmill/issues/209)) ([470891c](https://github.com/rochecompaan/patchmill/commit/470891c2cc57190b68ad82a578c06175fdfe6295))
* **workflow:** migrate planning pull request workflow ([#223](https://github.com/rochecompaan/patchmill/issues/223)) ([82955e3](https://github.com/rochecompaan/patchmill/commit/82955e3b0a89f8c3224eeeb5ee9e0e1babe44da6))
* **workflow:** use conventional titles for planning pull requests ([#228](https://github.com/rochecompaan/patchmill/issues/228)) ([2aa4024](https://github.com/rochecompaan/patchmill/commit/2aa40240e3b0283798d44e343612142d6e9154f2))


### Bug Fixes

* **deps:** fail fast on stale runtime dependencies ([#200](https://github.com/rochecompaan/patchmill/issues/200)) ([69bab32](https://github.com/rochecompaan/patchmill/commit/69bab325467d042565f6592232eace51020af5d4))
* **deps:** reuse pi-subagents upgrade PR ([#202](https://github.com/rochecompaan/patchmill/issues/202)) ([8a98c2d](https://github.com/rochecompaan/patchmill/commit/8a98c2db28047076e1fc83a7ebf5068cc4cac2e3))
* **deps:** support compiled pi-subagents workflow checks ([a0f7723](https://github.com/rochecompaan/patchmill/commit/a0f77235b08b0966378c03c188317965d8b1f911))
* **git:** ignore artifacts in planning workspace checks ([#241](https://github.com/rochecompaan/patchmill/issues/241)) ([d38514f](https://github.com/rochecompaan/patchmill/commit/d38514f598074b7dc5385e76be7313f1b28a9187))
* **run-once:** adopt blocked-agent commits when resuming implementation ([e57ef2c](https://github.com/rochecompaan/patchmill/commit/e57ef2c089a8ce0d95528263bc6d5d6d4ee73906))
* **run-once:** explain admission conflicts and safe retries ([#324](https://github.com/rochecompaan/patchmill/issues/324)) ([7a904f3](https://github.com/rochecompaan/patchmill/commit/7a904f330ba871f4e9fb344740abd699725e6379))
* **run-once:** make pending planning cleanup recoverable ([#246](https://github.com/rochecompaan/patchmill/issues/246)) ([e43dce4](https://github.com/rochecompaan/patchmill/commit/e43dce4367c0f4cac1e6fb2ac5359d7a44a3cb62))
* **run-once:** preserve ignored state during blocked retry ([#212](https://github.com/rochecompaan/patchmill/issues/212)) ([cd94670](https://github.com/rochecompaan/patchmill/commit/cd946704b7cd49f317c8feebef95b19f761b9a4d))
* **run-once:** prevent planning phase coordinator hangs ([#284](https://github.com/rochecompaan/patchmill/issues/284)) ([4c1b215](https://github.com/rochecompaan/patchmill/commit/4c1b2151f8d384026704aba49316a14084cd6ce1))
* **run-once:** reconcile merged revised planning heads ([#275](https://github.com/rochecompaan/patchmill/issues/275)) ([45d883a](https://github.com/rochecompaan/patchmill/commit/45d883aaca659dde8215c16d0b92a8b7991e0402))
* **run-once:** recover planning merges after history rewrites ([#266](https://github.com/rochecompaan/patchmill/issues/266)) ([f08e245](https://github.com/rochecompaan/patchmill/commit/f08e2453b922d2392cbc5719297126f56a429de3))
* **run-once:** recover revised planning pull requests ([#269](https://github.com/rochecompaan/patchmill/issues/269)) ([2ff7553](https://github.com/rochecompaan/patchmill/commit/2ff75530c21ec7e93152e0b7f74975958a6f5363))
* **run-once:** recover stale planning issue locks ([#277](https://github.com/rochecompaan/patchmill/issues/277)) ([9cb588b](https://github.com/rochecompaan/patchmill/commit/9cb588b8fa8e3587e53f1c9d9ab3172721df29d7))
* **run-once:** remove ignored phase-worktree content ([#299](https://github.com/rochecompaan/patchmill/issues/299)) ([d742a5b](https://github.com/rochecompaan/patchmill/commit/d742a5b4f0e36eb6441deb2a92146570e66eda3a))
* **run-once:** repair abbreviated implementation OID reports ([#315](https://github.com/rochecompaan/patchmill/issues/315)) ([dea6339](https://github.com/rochecompaan/patchmill/commit/dea633930af5d0002c953899eb78984fd3eb3f2f))
* **run-once:** restore planning phase terminal progress ([#251](https://github.com/rochecompaan/patchmill/issues/251)) ([932d9de](https://github.com/rochecompaan/patchmill/commit/932d9de2c9ee994b91d5fc597a11847ce5f1cf84))
* **run-once:** run-once starvation from approval waits ([#258](https://github.com/rochecompaan/patchmill/issues/258)) ([d43f913](https://github.com/rochecompaan/patchmill/commit/d43f913a725414e6c35ee5a0437d01a55e28b165))
* **run-once:** stamp fresh planning state with the frozen run clock ([736afa7](https://github.com/rochecompaan/patchmill/commit/736afa7743d793942ba545d61f192489d9e75548))
* **run-once:** stop ignored content blocking recovery and legacy cleanup ([#313](https://github.com/rochecompaan/patchmill/issues/313)) ([aab6451](https://github.com/rochecompaan/patchmill/commit/aab64512fccee063de81cda08a6f12244c32c6af))
* **run-once:** surface the agent blocker when its workspace is unsafe ([d24172a](https://github.com/rochecompaan/patchmill/commit/d24172adcb30d91d7287d088b04a141d740ec9fe))
* **run-once:** unblock committed planning artifact recovery ([#312](https://github.com/rochecompaan/patchmill/issues/312)) ([dada38a](https://github.com/rochecompaan/patchmill/commit/dada38aacd51a5fc8ecabb17b3d873d479b8dad2))
* **scripts:** remove skill files dropped by Superpowers updates ([#342](https://github.com/rochecompaan/patchmill/issues/342)) ([4907b03](https://github.com/rochecompaan/patchmill/commit/4907b038f0deed5f571660f9be28432e5e245b0a))
* **site:** patch unsafe stale cache reuse ([1978053](https://github.com/rochecompaan/patchmill/commit/1978053d51710260e7e15f5ddff28aa2e9ecc7c7))
* **site:** remediate dependency advisories ([#214](https://github.com/rochecompaan/patchmill/issues/214)) ([#218](https://github.com/rochecompaan/patchmill/issues/218)) ([da9b143](https://github.com/rochecompaan/patchmill/commit/da9b1437eb48505a7799e8fdfb94bde85988952d))
* **site:** update dependencies to clear audit advisories ([#333](https://github.com/rochecompaan/patchmill/issues/333)) ([05dafe9](https://github.com/rochecompaan/patchmill/commit/05dafe9e28b29883093a5a01bc03f36da886856e))
* **site:** update smol-toml to remediate avisory GHSA-7w5x-hrqm-74c2 ([#221](https://github.com/rochecompaan/patchmill/issues/221)) ([4c39619](https://github.com/rochecompaan/patchmill/commit/4c3961905ad447ddb2b64c69dc72eb01acd637c7))
* **skills:** align planning artifact paths with workflow ([ab590b8](https://github.com/rochecompaan/patchmill/commit/ab590b8733a818b615a20af5414253817cb1f229))
* **tests:** accept bundled Pi CLI paths ([c69b151](https://github.com/rochecompaan/patchmill/commit/c69b151bd1a31c96a46caf412e85ea09d7a28c30))
* **validation:** restore baseline quality gates ([#208](https://github.com/rochecompaan/patchmill/issues/208)) ([7a51191](https://github.com/rochecompaan/patchmill/commit/7a511913f6836f401b98052d62af1127721a7085))
* **workflow:** accept server pull ref for merged planning pull requests ([af1ef7c](https://github.com/rochecompaan/patchmill/commit/af1ef7c4dc81ed303486a877b550479b7e35a9ad))


### Performance Improvements

* **devenv:** run checkout CLI instead of building package on entry ([a9008fd](https://github.com/rochecompaan/patchmill/commit/a9008fd09b89b89fbfcdfb8af9934ccbad752f37))

## [0.20.0](https://github.com/rochecompaan/patchmill/compare/v0.19.0...v0.20.0) (2026-08-28)


### Features

* **deps:** automate pi-subagents upgrade pull requests ([cc09ad1](https://github.com/rochecompaan/patchmill/commit/cc09ad172e053558ebfcabcd9ad4b1ea0df62092))
* **pi:** persist safe subagent runtime metadata ([#146](https://github.com/rochecompaan/patchmill/issues/146)) ([9eaaac5](https://github.com/rochecompaan/patchmill/commit/9eaaac580ed4f03c662c87b2613cb87bb3ddf7d2))
* **quality:** add standalone code quality checks ([#192](https://github.com/rochecompaan/patchmill/issues/192)) ([34cb8de](https://github.com/rochecompaan/patchmill/commit/34cb8dece03f0910e204870851d25330b07252c7))
* **run-once:** Correlate per-child subagent progress and preserve pipeline accounting ([#196](https://github.com/rochecompaan/patchmill/issues/196)) ([f85b1e0](https://github.com/rochecompaan/patchmill/commit/f85b1e09eb9cf05c5026c1bf31dd7c9f8f524e74))
* **run-once:** format final results for terminals ([#181](https://github.com/rochecompaan/patchmill/issues/181)) ([521f074](https://github.com/rochecompaan/patchmill/commit/521f0747520d4535fded55148cd2878257df67d3))
* **run-once:** Render enriched subagent progress in the run-once console ([#198](https://github.com/rochecompaan/patchmill/issues/198)) ([d940d1c](https://github.com/rochecompaan/patchmill/commit/d940d1ccd92fccbd1731f259aa49a8cbc6d4f888))


### Bug Fixes

* **auth:** keep selected provider visible ([#176](https://github.com/rochecompaan/patchmill/issues/176)) ([1c05e3f](https://github.com/rochecompaan/patchmill/commit/1c05e3ffccefc9ea4357a282e19fa5f3f8d9ad12))

## [0.19.0](https://github.com/rochecompaan/patchmill/compare/v0.18.0...v0.19.0) (2026-08-06)


### Features

* **deps:** Automate Superpowers upgrade pull requests ([#141](https://github.com/rochecompaan/patchmill/issues/141)) ([1ad3a44](https://github.com/rochecompaan/patchmill/commit/1ad3a441ccf22c4cc643de9d10ef25c6d96b6490))
* **run-once:** Add deterministic abortable run-once Pi session streaming ([#131](https://github.com/rochecompaan/patchmill/issues/131)) ([d64f194](https://github.com/rochecompaan/patchmill/commit/d64f194196e660ddf3fa7ae0ddb2a5f5e0d84f23))
* **run-once:** repair implementation sessions missing final JSON ([#138](https://github.com/rochecompaan/patchmill/issues/138)) ([e50aaea](https://github.com/rochecompaan/patchmill/commit/e50aaea80a8d6acf586fa63bdaf1801d9f7c089c))
* **skills:** Split interactive planning into user-global Patchmill skills ([#132](https://github.com/rochecompaan/patchmill/issues/132)) ([0ce4337](https://github.com/rochecompaan/patchmill/commit/0ce4337355ab91d92a93de7ac0b6e72b3e9ca18f))
* **skills:** support agent-neutral interactive skills ([#134](https://github.com/rochecompaan/patchmill/issues/134)) ([bb27b1a](https://github.com/rochecompaan/patchmill/commit/bb27b1a7b29fad2acad3d8c887f81e80b94c8b7b))


### Bug Fixes

* **ci:** repair Pi dependency upgrade workflow ([d75afac](https://github.com/rochecompaan/patchmill/commit/d75afac43f9959e2388ec6404c46c22dbcbc832e))
* **cli:** sanitize inherited Pi package directory ([#120](https://github.com/rochecompaan/patchmill/issues/120)) ([4319009](https://github.com/rochecompaan/patchmill/commit/4319009899a96d5e2a58e86a14456f706f3b187f))
* **deps:** isolate Superpowers validation fixture ([45cce32](https://github.com/rochecompaan/patchmill/commit/45cce3285b9d4b3c54747f1139e7463db3b31e37))
* **pi:** Fix Pi extension package-root resolution ([#128](https://github.com/rochecompaan/patchmill/issues/128)) ([22c6b5a](https://github.com/rochecompaan/patchmill/commit/22c6b5a99a41b947f97372423b428f2361e0c937))
* **run-once:** Fix run-once approval recovery ([#140](https://github.com/rochecompaan/patchmill/issues/140)) ([62f5351](https://github.com/rochecompaan/patchmill/commit/62f5351ede2221690db05d37a9d60802e2b07af4))

## [0.18.0](https://github.com/rochecompaan/patchmill/compare/v0.17.0...v0.18.0) (2026-07-24)


### Features

* **ci:** automate Pi dependency upgrade PRs ([#112](https://github.com/rochecompaan/patchmill/issues/112)) ([51a74b2](https://github.com/rochecompaan/patchmill/commit/51a74b2e496bf87277fb060fe0f74ec63e1e5eea))
* **doctor:** Show Pi resource profiles in patchmill doctor ([#99](https://github.com/rochecompaan/patchmill/issues/99)) ([67ef0e0](https://github.com/rochecompaan/patchmill/commit/67ef0e0601bd52cb6edf373b7dbcbc55f6ba396e))
* **pi:** Upgrade Patchmill to Pi 0.80.10 ([#101](https://github.com/rochecompaan/patchmill/issues/101)) ([365b78c](https://github.com/rochecompaan/patchmill/commit/365b78cabb0b5adfee92b55db3f26ee9649827e6))
* **run-once:** Add run-once cost breakdown to PR summaries ([#113](https://github.com/rochecompaan/patchmill/issues/113)) ([dcccb33](https://github.com/rochecompaan/patchmill/commit/dcccb333b965a577e9811835a74e2e2fc12af402))
* **run-once:** Publish approval-gated run-once artifacts for review ([#114](https://github.com/rochecompaan/patchmill/issues/114)) ([40fd24c](https://github.com/rochecompaan/patchmill/commit/40fd24cae53d3c75a40a3d89dbf238eac65c7ccf))
* **skills:** add interactive Patchmill planning skill ([c550406](https://github.com/rochecompaan/patchmill/commit/c550406f6b1def73ee1a6106259cce5500280509))
* **skills:** Prevent handoff with failed validation or PR checks ([#103](https://github.com/rochecompaan/patchmill/issues/103)) ([ac06e8d](https://github.com/rochecompaan/patchmill/commit/ac06e8d5153f68c5c763e142290329f101809cf6))


### Bug Fixes

* **run-once:** Fix todo terminal status compatibility ([#111](https://github.com/rochecompaan/patchmill/issues/111)) ([5ffb046](https://github.com/rochecompaan/patchmill/commit/5ffb046dc7d923758d67c0d6aca92744e5ca00d1))
* **skills:** Prevent implementation handoff with unresolved subagents ([#105](https://github.com/rochecompaan/patchmill/issues/105)) ([75283f5](https://github.com/rochecompaan/patchmill/commit/75283f59ab17513d3724e5b5c826d59ea95cacc3))
* **skills:** skip setup in planning-only worktrees ([7b1c6aa](https://github.com/rochecompaan/patchmill/commit/7b1c6aa54f6ae829c8370c3ef5a6b3b0a6281122))

## [0.17.0](https://github.com/rochecompaan/patchmill/compare/v0.16.0...v0.17.0) (2026-07-17)


### Features

* **init:** default git handling to tracked config ([#91](https://github.com/rochecompaan/patchmill/issues/91)) ([d86c240](https://github.com/rochecompaan/patchmill/commit/d86c240d076d16bee44daa6fcc322326ed926482))
* **run-once:** keep run-once Pi session logs ([#95](https://github.com/rochecompaan/patchmill/issues/95)) ([24356cf](https://github.com/rochecompaan/patchmill/commit/24356cf5705389ac99de33fb5edd9f745a329983))
* **skills:** install patchmill wrappers for superpowers skills ([#93](https://github.com/rochecompaan/patchmill/issues/93)) ([a3737d5](https://github.com/rochecompaan/patchmill/commit/a3737d57230803393ad8d990a5e6dcd6ac8f54cf))


### Bug Fixes

* protect patchmill init pi dependency contract ([1f01cfe](https://github.com/rochecompaan/patchmill/commit/1f01cfea47fbb0c376f874c4a4281837892e71ef)), closes [#94](https://github.com/rochecompaan/patchmill/issues/94)
* **run-once:** resume blocked implementation safely ([#87](https://github.com/rochecompaan/patchmill/issues/87)) ([3d4cac8](https://github.com/rochecompaan/patchmill/commit/3d4cac89a89d03d3c6627eb8ea9fd0846a17ffaf))
* **skills:** load project skill pack in Pi runs ([f3c8bb9](https://github.com/rochecompaan/patchmill/commit/f3c8bb9f893f020d6ea4c9d37208d928861f8bfc)), closes [#82](https://github.com/rochecompaan/patchmill/issues/82)

## [0.16.0](https://github.com/rochecompaan/patchmill/compare/v0.15.1...v0.16.0) (2026-07-11)


### Features

* **cli:** add set-spec and set-plan artifact commands ([#78](https://github.com/rochecompaan/patchmill/issues/78)) ([745f0fa](https://github.com/rochecompaan/patchmill/commit/745f0fa2816c71903c8dfb1d90cf53de87a125b8))
* **skills:** add default visual evidence skill ([1eef7c6](https://github.com/rochecompaan/patchmill/commit/1eef7c6bc04556142eb545215b6d4695944475d0))


### Bug Fixes

* **run-once:** detect remote default branch for run-once base branch ([#72](https://github.com/rochecompaan/patchmill/issues/72)) ([fdd7304](https://github.com/rochecompaan/patchmill/commit/fdd7304908c7fc337d2a7501bd96b350546e90c0))
* **run-once:** trust configured and default tea users in artifact comments ([#80](https://github.com/rochecompaan/patchmill/issues/80)) ([c72afbd](https://github.com/rochecompaan/patchmill/commit/c72afbd6c927966ab5ad2c4b434ef24852c81050))
* **triage:** fix forgejo edited comment hydration ([#74](https://github.com/rochecompaan/patchmill/issues/74)) ([a7844c5](https://github.com/rochecompaan/patchmill/commit/a7844c5ada5e0cd384adb0b96ac5e06c18cf0a39))

## [0.15.1](https://github.com/rochecompaan/patchmill/compare/v0.15.0...v0.15.1) (2026-07-06)


### Bug Fixes

* **ci:** release-please.yml formatting ([0ce04b6](https://github.com/rochecompaan/patchmill/commit/0ce04b6a42712a0e04f220716fa7be60e655a3ca))
* **ci:** remove NODE_AUTH_TOKEN check ([3340ef7](https://github.com/rochecompaan/patchmill/commit/3340ef74b1d1ce10a9b1a45902c6c40a579420b9))

## [0.15.0](https://github.com/rochecompaan/patchmill/compare/v0.14.0...v0.15.0) (2026-07-06)


### Features

* **run-once:** hard-block run-once for unsafe branch bases ([#54](https://github.com/rochecompaan/patchmill/issues/54)) ([9f4da40](https://github.com/rochecompaan/patchmill/commit/9f4da408dbcd0b196564696646bde95e79a03fd2))
* **run-once:** implement PR handoff cleanup ([#56](https://github.com/rochecompaan/patchmill/issues/56)) ([57bc315](https://github.com/rochecompaan/patchmill/commit/57bc315e79ae65e1425ef0d71cc74b01d94ee63d))
* **run-once:** resolve run-once issue artifact sources ([#69](https://github.com/rochecompaan/patchmill/issues/69)) ([70e0215](https://github.com/rochecompaan/patchmill/commit/70e0215b0e4f7955535c3d2aa9a10c4b6bfcd678))
* **skills:** Add skill pack update command ([#63](https://github.com/rochecompaan/patchmill/issues/63)) ([558b87a](https://github.com/rochecompaan/patchmill/commit/558b87a6b369516839f2c8819773f7c92b83238e))


### Bug Fixes

* **run-once:** allow dev-env unblocker fixes ([f6f687a](https://github.com/rochecompaan/patchmill/commit/f6f687a154841a27e7818ac6e6b2ed366b7dea80))
* **run-once:** fix Forgejo PR descriptions with literal newline escapes ([#64](https://github.com/rochecompaan/patchmill/issues/64)) ([1fbfa22](https://github.com/rochecompaan/patchmill/commit/1fbfa223919f082f0f10ab4a947472a1895a3c86))
* **run-once:** log run-once selection skip diagnostics ([#55](https://github.com/rochecompaan/patchmill/issues/55)) ([5236882](https://github.com/rochecompaan/patchmill/commit/523688288fab0723d607c9d6672af8ff0af23d2f))
* **run-once:** preserve blocked state through review gates ([59090e0](https://github.com/rochecompaan/patchmill/commit/59090e09935dd374f4637e57efcd4d50e9016adf))
* **run-once:** resume clean blocked worktrees ([b1e3df9](https://github.com/rochecompaan/patchmill/commit/b1e3df9ebbf69f8955c44e50bf5f751b59ec7068))
* **triage:** avoid github search for triage issue listing ([#60](https://github.com/rochecompaan/patchmill/issues/60)) ([c5f12f0](https://github.com/rochecompaan/patchmill/commit/c5f12f02101741b1f81108ca17b2c5fd19197ee7))
* **triage:** fix dry-run triage malformed Pi JSON recovery ([#62](https://github.com/rochecompaan/patchmill/issues/62)) ([e79b744](https://github.com/rochecompaan/patchmill/commit/e79b7440346868666d9a76d65ed84d4a12d8cbb2))

## [0.14.0](https://github.com/rochecompaan/patchmill/compare/v0.13.0...v0.14.0) (2026-06-25)


### Features

* **skill-pack:** bump Superpowers to v6.0.3 ([#49](https://github.com/rochecompaan/patchmill/issues/49)) ([2b6b3c5](https://github.com/rochecompaan/patchmill/commit/2b6b3c56ef877d114e0e990131165a1dbefa9a67))


### Bug Fixes

* **npm:** normalize package bin path ([#47](https://github.com/rochecompaan/patchmill/issues/47)) ([49363ff](https://github.com/rochecompaan/patchmill/commit/49363ff565c1f2f9fc6f1130980b824031a000be))

## [0.13.0](https://github.com/rochecompaan/patchmill/compare/v0.12.0...v0.13.0) (2026-06-23)


### Features

* **auth:** add patchmill auth command ([#41](https://github.com/rochecompaan/patchmill/issues/41)) ([c368a73](https://github.com/rochecompaan/patchmill/commit/c368a731edecf986289ac4ce745ce4fc89490ef2))
* **run-once:** recover blocked run workspaces ([#45](https://github.com/rochecompaan/patchmill/issues/45)) ([4a43a77](https://github.com/rochecompaan/patchmill/commit/4a43a77e7c5ccaee0eb51c92d2fe066a99266021))
* **setup-test-repo:** show setup-test-repo seed progress ([#42](https://github.com/rochecompaan/patchmill/issues/42)) ([b8815be](https://github.com/rochecompaan/patchmill/commit/b8815be1bc0abb29da4d890e7e4e2a45df73c381))
* **triage:** process triage issues oldest first ([#44](https://github.com/rochecompaan/patchmill/issues/44)) ([db97966](https://github.com/rochecompaan/patchmill/commit/db97966f7d4bcdd0d1d3d16c3c5e6451082206e6))


### Bug Fixes

* **init:** improve init git hygiene ([#46](https://github.com/rochecompaan/patchmill/issues/46)) ([558c8a0](https://github.com/rochecompaan/patchmill/commit/558c8a04247afa167d20f67806cd33d28ecca1d7))

## [0.12.0](https://github.com/rochecompaan/patchmill/compare/v0.11.0...v0.12.0) (2026-06-15)


### Features

* **cli:** add version command ([9149d64](https://github.com/rochecompaan/patchmill/commit/9149d64fbd56c207447a23a4f58afd7a4e1fac19))
* **init:** prompt for git policy ([#31](https://github.com/rochecompaan/patchmill/issues/31)) ([aac22a6](https://github.com/rochecompaan/patchmill/commit/aac22a6028175a0a04a4b6bf75243550c6b27358))
* **run-once:** add development environment readiness stage ([#32](https://github.com/rochecompaan/patchmill/issues/32)) ([00043a3](https://github.com/rochecompaan/patchmill/commit/00043a3c5ad97cac1b6e8ec9ee75a0d6b9b9bfd7))
* **run-once:** advance run-once workflow states ([#30](https://github.com/rochecompaan/patchmill/issues/30)) ([fcdd44d](https://github.com/rochecompaan/patchmill/commit/fcdd44d49702b8e7b3b0eeffb4e61f0a5fe0cec0))

## [0.11.0](https://github.com/rochecompaan/patchmill/compare/v0.10.0...v0.11.0) (2026-06-13)


### Features

* **skills:** add full review implementation skill option ([#27](https://github.com/rochecompaan/patchmill/issues/27)) ([54d4862](https://github.com/rochecompaan/patchmill/commit/54d486272a19019a325e928bcae60a4728c6c2fb))
* **skills:** add module-size to recommended pack ([24fa520](https://github.com/rochecompaan/patchmill/commit/24fa520f866880eab1279ac09d9b5e9a4c8aed2a))
* **skills:** add single-worker review skill ([c9abd94](https://github.com/rochecompaan/patchmill/commit/c9abd946127adc99b96133e94e7daa4a12866aa5))

## [0.10.0](https://github.com/rochecompaan/patchmill/compare/v0.9.0...v0.10.0) (2026-06-12)


### Features

* **workflow:** add configurable workflow approval gates ([#26](https://github.com/rochecompaan/patchmill/issues/26)) ([eedd881](https://github.com/rochecompaan/patchmill/commit/eedd881d3fc3ceb21d88a35b28b3cc94b7fe20b4))


### Bug Fixes

* **setup-test-repo:** make copied fixtures writable ([7ca5bc8](https://github.com/rochecompaan/patchmill/commit/7ca5bc8f3d0d1caced5e3d71681c1582499131d1))
* **triage:** fetch Forgejo issue snapshots from list JSON ([239a9d8](https://github.com/rochecompaan/patchmill/commit/239a9d8854840417054e4cd5a5377e7dbfd7085a))

## [0.9.0](https://github.com/rochecompaan/patchmill/compare/v0.8.0...v0.9.0) (2026-06-09)


### Features

* **run-once:** execute by default ([dab7ff0](https://github.com/rochecompaan/patchmill/commit/dab7ff06996fa7a1d667e30d93cba9aca3b4bffa))
* **triage:** add blocked issue triage workflow ([#24](https://github.com/rochecompaan/patchmill/issues/24)) ([587333c](https://github.com/rochecompaan/patchmill/commit/587333cdd837e5df133ec3949192258f9f013e4e))
* **triage:** stream tool-call output by default ([#23](https://github.com/rochecompaan/patchmill/issues/23)) ([1234556](https://github.com/rochecompaan/patchmill/commit/1234556811d0b1e4cfcf53dd78db9405f83ea433))


### Bug Fixes

* **nix:** include fixtures in runtime package ([7b6f879](https://github.com/rochecompaan/patchmill/commit/7b6f8791f487ee3e62bcd6badfea34cd238cecea))

## [0.8.0](https://github.com/rochecompaan/patchmill/compare/v0.7.1...v0.8.0) (2026-06-06)


### Features

* **cli:** add setup test repo command ([#21](https://github.com/rochecompaan/patchmill/issues/21)) ([581e907](https://github.com/rochecompaan/patchmill/commit/581e907100126e4af15ae497893bdc3e0d5628fa))
* **triage:** stream progress output ([#19](https://github.com/rochecompaan/patchmill/issues/19)) ([6a0d009](https://github.com/rochecompaan/patchmill/commit/6a0d0098b5e31e6dbf32a2119f3464ddc5c5d932))

## [0.7.1](https://github.com/rochecompaan/patchmill/compare/v0.7.0...v0.7.1) (2026-06-03)


### Bug Fixes

* **init:** add Patchmill-owned Pi auth setup ([#17](https://github.com/rochecompaan/patchmill/issues/17)) ([949136a](https://github.com/rochecompaan/patchmill/commit/949136a3e447c0c73c5c69f566ee72ee0f3aa582))

## [0.7.0](https://github.com/rochecompaan/patchmill/compare/v0.6.0...v0.7.0) (2026-06-03)


### Features

* **init:** add auth provider selector ([#15](https://github.com/rochecompaan/patchmill/issues/15)) ([9404ec4](https://github.com/rochecompaan/patchmill/commit/9404ec4d59085dd2b5934db83322f1968c0dbf2b))

## [0.6.0](https://github.com/rochecompaan/patchmill/compare/v0.5.1...v0.6.0) (2026-06-02)


### Features

* **init:** add interactive Pi model selector ([#14](https://github.com/rochecompaan/patchmill/issues/14)) ([dbf9b96](https://github.com/rochecompaan/patchmill/commit/dbf9b961b93fc3e6d515a6508832eab338f7ee9e))
* **triage:** run default triage without flags ([#12](https://github.com/rochecompaan/patchmill/issues/12)) ([6ba17d9](https://github.com/rochecompaan/patchmill/commit/6ba17d95af3f4de1d1737fe236cfd97a9b7ca079))

## [0.5.1](https://github.com/rochecompaan/patchmill/compare/v0.5.0...v0.5.1) (2026-06-01)


### Bug Fixes

* **nix:** update and check npm deps hash ([41a0b2a](https://github.com/rochecompaan/patchmill/commit/41a0b2aec0ec1b24917b874ac0bca6d22af92fad))
* **release:** format generated release files ([f3e877b](https://github.com/rochecompaan/patchmill/commit/f3e877b4384b5fa8aa14d810282f62867f753751))

## [0.5.0](https://github.com/rochecompaan/patchmill/compare/v0.4.0...v0.5.0) (2026-06-01)


### Features

* **init:** add Pi provider onboarding ([#9](https://github.com/rochecompaan/patchmill/issues/9)) ([19ce441](https://github.com/rochecompaan/patchmill/commit/19ce4415f8207d48eb99c92f7d0aff21de6581d8))

## [0.4.0](https://github.com/rochecompaan/patchmill/compare/v0.3.2...v0.4.0) (2026-05-31)


### Features

* **labels:** automate approved setup ([cdcd8a0](https://github.com/rochecompaan/patchmill/commit/cdcd8a01cac4f4b70a7e569f6e864161d8a9c57b))

## [0.3.2](https://github.com/rochecompaan/patchmill/compare/v0.3.1...v0.3.2) (2026-05-31)


### Bug Fixes

* **init:** make installed skills owner-writable ([035c2fa](https://github.com/rochecompaan/patchmill/commit/035c2fac4167070719ed5b30f134ccacee137f69))
* **init:** make patchmill setup local-only ([e04351b](https://github.com/rochecompaan/patchmill/commit/e04351bf526121f731f3d29d14a23cd30b0ecd68))
* **init:** use local git excludes ([2ad36df](https://github.com/rochecompaan/patchmill/commit/2ad36dfbfe100bdd9589031de598bcaaffb103c8))

## [0.3.1](https://github.com/rochecompaan/patchmill/compare/v0.3.0...v0.3.1) (2026-05-31)


### Bug Fixes

* **nix:** bundle skills in package ([d8ece26](https://github.com/rochecompaan/patchmill/commit/d8ece26528832c9a7f977d282341be4009433c2d))

## [0.3.0](https://github.com/rochecompaan/patchmill/compare/v0.2.1...v0.3.0) (2026-05-31)


### Features

* **triage:** add structured triage guidance ([aec2da5](https://github.com/rochecompaan/patchmill/commit/aec2da5da8da71e70b6da0a7d5c76c66f70c041c))


### Bug Fixes

* **nix:** update release npm deps hash ([539b493](https://github.com/rochecompaan/patchmill/commit/539b49316502dce7ed4295b02385a2f5d2b109ad))
* **release:** update nix hash in release workflow ([5b1aaf8](https://github.com/rochecompaan/patchmill/commit/5b1aaf8bf71a23823a8cde28153269f69b63c7d4))

## [0.2.1](https://github.com/rochecompaan/patchmill/compare/v0.2.0...v0.2.1) (2026-05-31)


### Bug Fixes

* **nix:** update npm deps hash ([2999d82](https://github.com/rochecompaan/patchmill/commit/2999d824c2d1e9c2e22bae7f39e32b2b6fa734a3))
* **release:** use plain version tags ([ec43aa9](https://github.com/rochecompaan/patchmill/commit/ec43aa96deac01798f14f33d8451bedaf7621304))

## [0.2.0](https://github.com/rochecompaan/patchmill/compare/patchmill-v0.1.0...patchmill-v0.2.0) (2026-05-30)


### Features

* bootstrap patchmill ([fd803df](https://github.com/rochecompaan/patchmill/commit/fd803df6f2852d6f9ee838678a4d465c1f2c4f79))
* **cleanup:** replace tilt cleanup with hooks ([0a56588](https://github.com/rochecompaan/patchmill/commit/0a56588292afa470c91e3a5df3f85939b862ce00))
* **cli:** add init and doctor commands ([cd691cf](https://github.com/rochecompaan/patchmill/commit/cd691cf2bb9459de29cbcea2f7c82065f18fafea))
* **cli:** add patchmill command dispatcher tests ([d9462f7](https://github.com/rochecompaan/patchmill/commit/d9462f7b3848da1aaff589af89201918f092ae9b))
* **config:** add patchmill defaults ([b8502d5](https://github.com/rochecompaan/patchmill/commit/b8502d5840e234366e67734ba15af04ca0ecc837))
* **config:** load patchmill project config ([ac0cf84](https://github.com/rochecompaan/patchmill/commit/ac0cf84b6624618d99056652ac2f3f0c022b99f4))
* **config:** load skills settings ([2325c43](https://github.com/rochecompaan/patchmill/commit/2325c43584ee50e72cdf84a48b0c0b8872a46fb3))
* **config:** prefer patchmill environment variables ([ca91dfb](https://github.com/rochecompaan/patchmill/commit/ca91dfbbb288bcb01609078f8485f440fcb9bfa8))
* **config:** wire patchmill config into workflows ([a37d6d7](https://github.com/rochecompaan/patchmill/commit/a37d6d7c31be112118e0b1768693da51c0a76029))
* **doctor:** add read-only readiness checks ([52ae07a](https://github.com/rochecompaan/patchmill/commit/52ae07ab4b98426f6065e04544d1498abf457f34))
* **doctor:** wire readiness command ([1c33e67](https://github.com/rochecompaan/patchmill/commit/1c33e67201739fd223270f3c126632cf96e2cada))
* **git:** add configurable worktree strategy ([7cab075](https://github.com/rochecompaan/patchmill/commit/7cab07527f91282d602f70e9f919d17f4c77f4db))
* **host:** add forgejo tea provider ([2516e25](https://github.com/rochecompaan/patchmill/commit/2516e2586d0b137899c44c70b9eee39aed107dd7))
* **host:** split visual evidence upload from policy ([610d149](https://github.com/rochecompaan/patchmill/commit/610d1491bf6452167684ae1f0100e7e223b645e4))
* **init:** hand off pi provider setup ([24d89a5](https://github.com/rochecompaan/patchmill/commit/24d89a506f4a41471f4a485d0f551f448668cd8a))
* **init:** write minimal patchmill config ([9cdb213](https://github.com/rochecompaan/patchmill/commit/9cdb213eb3b81a63d10978a5e102e2b4569ac2f2))
* install project-local default skills ([#2](https://github.com/rochecompaan/patchmill/issues/2)) ([e05d8d9](https://github.com/rochecompaan/patchmill/commit/e05d8d98d6424d04162ceec3af2c7bcb5a81ceb6))
* **nix:** add patchmill package derivation ([9950762](https://github.com/rochecompaan/patchmill/commit/9950762c4bbd3af5a7b92d295a26c6ae6bca13cc))
* **nix:** expose patchmill flake package ([6c51681](https://github.com/rochecompaan/patchmill/commit/6c51681c3aa45ddeeb84f54fa81d7f476c0553b8))
* **paths:** use patchmill state and log paths ([e77bd24](https://github.com/rochecompaan/patchmill/commit/e77bd245e2ee47f3060a0f582841b839dada5cd0))
* **pi:** add concrete pi runner ([1a6512a](https://github.com/rochecompaan/patchmill/commit/1a6512ad8ada41830cd5e72397d71cf65bc3e1fd))
* **policy:** define configurable project workflow policy ([28588f9](https://github.com/rochecompaan/patchmill/commit/28588f98ec13bf4b5da8b3ccb718fec1ef03a11a))
* **policy:** document pi task contracts ([f356fe0](https://github.com/rochecompaan/patchmill/commit/f356fe009750a441dce77dd145348ac7972b3a67))
* **policy:** generalize triage taxonomy ([9e4117b](https://github.com/rochecompaan/patchmill/commit/9e4117bd4de5fa7ff1d2d79d9106a64a2f7c319c))
* **prompts:** render prompts from configured skills ([dfb3857](https://github.com/rochecompaan/patchmill/commit/dfb38571a519d5d8394ab57b282f1a5c4eda1ad3))
* **providers:** add github gh host support ([c275164](https://github.com/rochecompaan/patchmill/commit/c2751645f4937e06c5cc28168ebe51660dc603bd))
* **run-once:** honor triage state blockers ([47daa08](https://github.com/rochecompaan/patchmill/commit/47daa08b68bd8d8c1bad0b79bb8705725c2e7a92))
* **runtime:** bundle Pi todo extension ([ce0afd8](https://github.com/rochecompaan/patchmill/commit/ce0afd82c95d74a306ea700e5ff430e5cf34938a))
* **skills:** add default issue triage skill ([ab1e0ea](https://github.com/rochecompaan/patchmill/commit/ab1e0eae1d10c23033efa558fdb21cf52728b163))
* **triage:** add change reporting helpers ([d47f87e](https://github.com/rochecompaan/patchmill/commit/d47f87ec61b77fb85d94a2d11bd30d74a5b13c07))
* **triage:** add configurable state map ([5f9ca22](https://github.com/rochecompaan/patchmill/commit/5f9ca22d5aedad23ab147b94d958e046e225996a))
* **triage:** add skill preview agent ([e037de3](https://github.com/rochecompaan/patchmill/commit/e037de3f53e93abab1fa604b27ef9b6c31df5db1))
* **triage:** execute by default ([8531466](https://github.com/rochecompaan/patchmill/commit/8531466efa2e2d246cbda4dbcd437d7269cb3770))
* **triage:** integrate skill-managed pipeline ([dab05c3](https://github.com/rochecompaan/patchmill/commit/dab05c3b73d6a6567c66ce293857dcfd834b3823))
* **triage:** run skill-managed execution ([8c0591e](https://github.com/rochecompaan/patchmill/commit/8c0591e4dc6cf9ac96d6012b27580e37868ef337))
* **triage:** use configured triage skill ([41cbe7e](https://github.com/rochecompaan/patchmill/commit/41cbe7ee7f086256547ba08d18d10fe9c62d203b))
* **triage:** wire state map into cli policies ([53f0eb3](https://github.com/rochecompaan/patchmill/commit/53f0eb3a159ff54223e2ac060296b8d39ad2b63d))
* **workflow:** add direct skills config ([b5e85d3](https://github.com/rochecompaan/patchmill/commit/b5e85d3b3e58c67e519bdecb755be8963531d23a))


### Bug Fixes

* **cli:** update run-once triage imports ([33776df](https://github.com/rochecompaan/patchmill/commit/33776df564f72dc7e8431aedcae82227e9128454))
* **cli:** update triage references after move ([426b00e](https://github.com/rochecompaan/patchmill/commit/426b00e989f84520757993c760d9ba8e827752aa))
* **config:** enforce approval and triage thinking ([15f5a3e](https://github.com/rochecompaan/patchmill/commit/15f5a3ea0994f737d4e6cb42ab8e546d752e4c2e))
* **doctor:** honor configured readiness paths ([9d2d6e6](https://github.com/rochecompaan/patchmill/commit/9d2d6e66e97f712be325ad1118faed9ed97a1821))
* **init:** clarify pi setup handoff failures ([582f726](https://github.com/rochecompaan/patchmill/commit/582f726cc8f9f345127be46150450939a3f1c7d7))
* **nix:** pin patchmill npm dependencies ([f0e63af](https://github.com/rochecompaan/patchmill/commit/f0e63af7ed2a3c5c148501d2f8741837bfd0f8b7))
* **nix:** run patchmill outside node_modules ([90f2253](https://github.com/rochecompaan/patchmill/commit/90f225385d2471dd84dfc8161059878880b91433))
* **onboarding:** validate skills and gate pi handoff ([9ff8606](https://github.com/rochecompaan/patchmill/commit/9ff86069f0686adbaf37e152cd5e68df037f3856))
* **pipeline:** require landing skill for direct land ([3c3388e](https://github.com/rochecompaan/patchmill/commit/3c3388e37f41b482d7e8f21460972d8a12a24ca0))
* **prompts:** preserve skills landing safeguards ([92fb5da](https://github.com/rochecompaan/patchmill/commit/92fb5daf4696b1d3c41f34380f19a6fde4d4b339))
* **run-once:** load bundled pi-subagents ([d0b92c7](https://github.com/rochecompaan/patchmill/commit/d0b92c7e5bffefa919d5543717be74d657c5e679))
* **run-once:** preserve state blockers with custom exclusions ([8a80b60](https://github.com/rochecompaan/patchmill/commit/8a80b6084b9e8a70823b662066e9105444cd5c0a))
* **triage:** clean up dry-run prompt temp files ([b44cb83](https://github.com/rochecompaan/patchmill/commit/b44cb83946498f85b1d0d8be698c0a2d84008de4))
* **triage:** finish classifier cleanup ([abffbf1](https://github.com/rochecompaan/patchmill/commit/abffbf1ca6698118ea49db24f805609399af30c1))
* **triage:** harden change reporting ([4b9d7ad](https://github.com/rochecompaan/patchmill/commit/4b9d7ad17d6418648d671d41103b0bdc97979bca))
* **triage:** include state map in execute prompt ([79d1cb7](https://github.com/rochecompaan/patchmill/commit/79d1cb7ed919d53ea2dec45b71b5612c8a3bdb88))
* **triage:** load bundled dry-run skill ([eb6842c](https://github.com/rochecompaan/patchmill/commit/eb6842c8dceea41ba89009a9631eca5d76a8532f))
* **triage:** pass configured skills to agent ([b8998ad](https://github.com/rochecompaan/patchmill/commit/b8998ad149a5c634791953f37a2fbd809bf86fc8))
* **triage:** remove classifier policy remnants ([786553b](https://github.com/rochecompaan/patchmill/commit/786553bafdc4689e1a99f8f5a7dbaa562e6c78b3))
* **triage:** remove stale classifier remnants ([fd14108](https://github.com/rochecompaan/patchmill/commit/fd14108d5a850441e38baf17a920fee848398da3))
* **triage:** update bundled skill for execution ([bf534c6](https://github.com/rochecompaan/patchmill/commit/bf534c6e96e58b277c470b463db2d010df5e3563))
* **workflow:** preserve default skills when merging ([3e37650](https://github.com/rochecompaan/patchmill/commit/3e37650ba431a61ce6c853d7270d89152ac61494))

## 0.1.0

Initial development release.
