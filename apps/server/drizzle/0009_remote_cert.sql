-- A friend's router share uses a self-signed certificate, pinned from the invite's fingerprint.
ALTER TABLE `remote_servers` ADD `cert_pem` text;
