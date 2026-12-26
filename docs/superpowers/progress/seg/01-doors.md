# Segment 01 — Doors

status: done
commits: b081f4c, 8c3bb11
gates: tsc=0 eslint=0 tests=2455/2455
evidence: tests/remote-access-proxy.test.ts 13/13; full suite 2455/2455; deviation #16 appended

## Tasks

- [x] 01.1 Listener injects the host secret; three tests
- [x] 01.2 docs/waffle.md #16 records the door model

## Notes
The listener now injects the host secret on every forwarded request (pairing door included) and strips any client-supplied one. `proxy.ts` was not touched. The existing test that asserted the header was stripped now asserts it is replaced by the host's secret.

## Blocked
(nothing)

## Deviations
(none)
