# Shellfiend: Doomroom Overdrive

A visual control plane for agentic work.

An agent gets a workcell: a Unix user, a workspace and a boundary. Inside the
workcell the agent has a model and a shell, and it does what it wants. The
Demiurge is the process outside. It makes the workcells, holds the credentials,
and decides what crosses the boundary. You see all of it in one cockpit and you
change it with switches or with a sentence.

This README is a placeholder. The full description is in
[docs/DESIGN.md](docs/DESIGN.md). The words that the product uses are in
[docs/WORDS.md](docs/WORDS.md).

## What you need

- Linux with Docker
- Node 24 or later
- A model endpoint in the OpenAI format or the Anthropic format

## Start it

```sh
npm install
npm run build:images
(cd ui && npm install)
npm run build:ui
npm start
```

## Test it

```sh
npm test
```

The tests start real containers and try to break out of them. They also do a
check that each switch does what it says. Most tests use a scripted model. Some
tests need a local model endpoint and they tell you when it is not there.

## License

MIT. See [LICENSE](LICENSE).
