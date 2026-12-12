# test-support/fake-email

Lažni prijenosnik e-pošte u memoriji (`createFakeEmailTransport`) za testove servisa iz [server/external/email](../../server/external/email/README.md). Poruke se samo pamte (`outbox`), mreža se ne dira; `failWith` ubacuje kvar prijenosnika (`rejected`, `unavailable`). Izdvojen je iz područja jer proizvodni kod ne sadrži lažne prijenosnike i ne uvozi `test-support/` ([docs/server-map.md](../../docs/server-map.md) §2).
