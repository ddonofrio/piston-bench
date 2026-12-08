# AGENTS.md

Piston Bench is a standalone test bench for piston engines. It measures combustion, exhaust and output at the crankshaft under dynamometer load. Motor Bench will bring this model together with other independently usable component benches. Read [README.md](README.md) for the model and how to run it.

## Standing orders

- **English only.** Code, identifiers, comments, documentation, UI copy, test names, commit messages, branch names and pull requests are written in English, whatever language the conversation uses.
- **Human authors only.** Commits credit people, never tools. Do not add `Co-Authored-By`, `Signed-off-by` or any other trailer naming an AI agent, LLM or assistant, and do not mention one as an author in commit messages or pull requests. Only humans may be listed as authors or co-authors.
- **Engines are data.** Each engine has one preset file in `src/presets/`. Keep the simulation independent of specific engine names and preset ids.
- **Cite or flag every preset value.** Published figures carry a source in the preset's `sources`; any value without one is listed in `estimated`. A calibrated preset has a test that keeps its rated torque and power in range.
- **Keep the test engine stable.** `test-single-cylinder` is the fixture the behavioural tests are calibrated against. Change its values only together with the tests.
- **Run `npm test` before committing.** Also run `npm run build` when you touch the UI.

## Layout

```
src/cycle.js        one cylinder's crank-angle-resolved four-stroke cycle, in named stages
src/bench.js        shaft dynamics, dynamometer, starter and mounts, drives cylinder 1
src/cylinder.js     cylinders 2…N, each with its own cycle state, one firing interval apart
src/presets/        engine presets (data only) and the preset registry
src/settings.js     control specs and defaults
src/*.js            sub-models: gas, exhaust, fuel film, piston, thermal, secondary combustion, ignition, choke
src/main.js         browser UI; src/sound.js, audio-*.js audio; graphics.js, *-view.js drawing
test/               node:test suites
```

Keep the simulation modules (`cycle.js`, `bench.js`, `cylinder.js`, `presets/` and the sub-models) independent of the DOM and Web Audio so they can run in headless tests, in a worker or within Motor Bench.
