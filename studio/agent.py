"""HTTP-facing facade; capabilities are resolved from the configured Harness."""
from .harness.kernel import boot


def start(app, profile=None):
    app.HARNESS = boot(app, profile)


def history(app, con, identity):
    return app.HARNESS.service('sessions').history(con, identity)


def submit(app, identity, body):
    return app.HARNESS.service('agent_loop')(identity, body)
