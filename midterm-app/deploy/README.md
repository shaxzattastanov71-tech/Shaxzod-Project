# Deployment templates

Review both templates before use. They assume the application lives in `/opt/event-board/midterm-app`, the system account is `eventboard`, Nginx is the single reverse proxy, and the domain is replaced with your real domain.

- `event-board.service`: systemd unit; restricts filesystem writes to `api/`.
- `nginx-event-board.conf`: HTTP reverse proxy and 10 KB request-size limit. Add TLS with Certbot after DNS points to the VPS.
- `../deploy.sh`: pull, install locked production dependencies, audit, restart and show status. It requires a Git remote named `origin`, branch `main`, and an already-installed systemd unit.

Keep `.env` and the SQLite database on the server only. Verify permissions, `nginx -t`, service status, HTTPS and the live health endpoint after setup.
