"""No network required: verify public address admission and DNS pinning guards."""
import os
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

with patch.dict(os.environ, {"HIVE_DIALER_TOKEN": "x" * 48}):
    relay = runpy.run_path(str(Path(__file__).with_name("public-egress-proxy.py")))

class AddressPolicyTests(unittest.TestCase):
    def test_public_domain_syntax_is_not_an_address_or_local_suffix(self):
        self.assertTrue(relay["valid"]("www.cloudflare.com"))
        self.assertTrue(relay["valid"]("xn--bcher-kva.de"))
        for address in ("127.0.0.1", "169.254.169.254", "example.test", "foo.localhost",
                        "hive.internal", "github.com:443", "localhost", "01.0.0.1", "foo..com"):
            self.assertFalse(relay["valid"](address), address)

    def test_public_ipv4_policy_excludes_local_special_and_reserved_targets(self):
        self.assertTrue(relay["safe"]("93.184.216.34"))
        for address in ("127.0.0.1", "0.0.0.0", "10.0.0.1", "100.64.0.1", "169.254.169.254",
                        "192.168.1.1", "172.20.0.1", "192.0.2.1", "224.0.0.1", "255.255.255.255"):
            self.assertFalse(relay["safe"](address), address)

    def test_mixed_dns_result_is_rejected_before_creating_an_outbound_socket(self):
        fake = [(2, 1, 6, "", ("93.184.216.34", 443)),(2, 1, 6, "", ("127.0.0.1", 443))]
        with patch("socket.getaddrinfo", return_value=fake), patch("socket.socket") as create:
            with self.assertRaises(ValueError):
                relay["dial"]("www.example.org")
            create.assert_not_called()

    def test_connection_uses_exact_validated_address_and_does_not_resolve_again(self):
        addr = "93.184.216.34"
        fake = [(2, 1, 6, "", (addr, 443))]
        with patch("socket.getaddrinfo", return_value=fake) as resolve, patch("socket.socket") as create:
            peer = relay["dial"]("www.example.org")
            resolve.assert_called_once()
            create.assert_called_once()
            peer.connect.assert_called_once_with((addr, 443))

if __name__ == "__main__":
    unittest.main()
