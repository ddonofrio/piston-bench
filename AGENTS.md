# AGENTS.md

Piston Bench is an engine simulator that will become the engine model of a car video game: players tune engines and measure them on the dynamometer. Read [README.md](README.md) for the model and how to run it.

## Standing orders

- **English only.** Code, identifiers, comments, documentation, UI copy, test names, commit messages, branch names and pull requests are written in English, whatever language the conversation uses.
- **Human authors only.** Commits credit people, never tools. Do not add `Co-Authored-By`, `Signed-off-by` or any other trailer naming an AI agent, LLM or assistant, and do not mention one as an author in commit messages or pull requests. Only humans may be listed as authors or co-authors.
- **Engines are data.** A specific vehicle lives in `src/presets/` as one file. Simulation code never names a vehicle or branches on a preset id.
- **Cite or flag every preset value.** Published figures carry a source in the preset's `sources`; any value without one is listed in `estimated`. A calibrated preset has a test that keeps its rated torque and power in range.
- **Keep the test engine stable.** `test-single-cylinder` is the fixture the behavioural tests are calibrated against. Change its values only together with the tests.
- **Run `npm test` before committing.** Also run `npm run build` when you touch the UI.

## Layout

```
src/cycle.js        one cylinder's crank-angle-resolved four-stroke cycle, in named stages
src/bench.js        shaft dynamics, dynamometer, road mode, starter, mounts; drives cylinder 1
src/cylinder.js     cylinders 2…N, each with its own cycle state, one firing interval apart
src/vehicle.js      clutch, gearbox, final drive and road load for road mode
src/presets/        engine presets (data only) and the preset registry
src/settings.js     control specs and defaults
src/*.js            sub-models: gas, exhaust, fuel film, piston, thermal, secondary combustion, ignition, choke
src/main.js         browser UI; src/sound.js, audio-*.js audio; graphics.js, *-view.js drawing
test/               node:test suites
```

The simulation modules (`cycle.js`, `bench.js`, `cylinder.js`, `vehicle.js`, `presets/` and the sub-models) must stay free of DOM and Web Audio so they can run headless, in a worker or in the game.
