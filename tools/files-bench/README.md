# File transfer benchmark

Measures how fast a server takes in a file, sends it out, and does both at once (the
receiver downloads each chunk as it lands). It checks every chunk and deletes the messages
it sent. Python 3.9 or later, standard library only.

Use two throwaway accounts that share a conversation, on a server you may test. Put their
session tokens in the environment, never on the command line:

```sh
export RAVEN_BENCH_SENDER_TOKEN=... RAVEN_BENCH_RECEIVER_TOKEN=... RAVEN_BENCH_CONVERSATION_ID=...
python tools/files-bench/bench.py https://raven.example.org --size-mb 256 --connections 4 --runs 3
```

`--drop` uploads half, cuts every connection in the middle of a chunk, and reports how soon
the first missing chunk is stored after resuming and how much was sent again.

MB is a million bytes, except in `--size-mb`, which is 1024 × 1024. Both ends run on the
same machine, so "send to received" shares its connection between them.
