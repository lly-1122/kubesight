import base64
import json
import pathlib
import threading
import types
import unittest
import urllib.error
import urllib.request

import yaml


def load_cluster_mgr_module():
    yaml_path = pathlib.Path(__file__).resolve().parent.parent / "deploy" / "cluster-mgr.yaml"
    docs = list(yaml.safe_load_all(yaml_path.read_text(encoding="utf-8")))
    code = None
    for doc in docs:
        if isinstance(doc, dict) and doc.get("kind") == "ConfigMap" and doc["metadata"]["name"] == "kubesight-cluster-mgr-code":
            code = doc["data"]["cluster_mgr.py"]
            break
    assert code, "cluster_mgr.py not found in deploy/cluster-mgr.yaml"
    mod = types.ModuleType("cluster_mgr")
    exec(compile(code, "cluster_mgr.py", "exec"), mod.__dict__)
    return mod


M = load_cluster_mgr_module()

FAKE_CA_B64 = base64.b64encode(b"-----BEGIN CERTIFICATE-----\nMIIBFAKE\n-----END CERTIFICATE-----\n").decode()
FAKE_CERT_B64 = base64.b64encode(b"-----BEGIN CERTIFICATE-----\nMIIBMUTUAL\n-----END CERTIFICATE-----\n").decode()
FAKE_KEY_B64 = base64.b64encode(b"-----BEGIN PRIVATE KEY-----\nMIIBKEY\n-----END PRIVATE KEY-----\n").decode()


class TestClusterMgrCore(unittest.TestCase):
    def test_validate_cluster_name(self):
        self.assertEqual(M.validate_cluster_name("prod-shop"), ("prod-shop", None))
        self.assertEqual(M.validate_cluster_name("Staging-01"), ("staging-01", None))
        for bad in ("", "main", "MAIN", "all", "default", "-bad", "bad-", "a", "bad_name", "has space"):
            name, err = M.validate_cluster_name(bad)
            self.assertIsNone(name, f"{bad} should be rejected")
            self.assertIsNotNone(err)

    def test_validate_k8s_server_url_blocks_ssrf_and_loopback(self):
        url, err = M.validate_k8s_server_url("https://192.168.10.20:16443/")
        self.assertEqual(url, "https://192.168.10.20:16443")
        self.assertIsNone(err)

        for bad in (
            "http://192.168.10.20:6443",
            "https://127.0.0.1:6443",
            "https://localhost:6443",
            "https://0.0.0.0:16443",
            "https://169.254.169.254/latest",
            "https://user:pass@192.168.10.20:6443",
            "https://192.168.10.20:6443\nnewline",
        ):
            u, e = M.validate_k8s_server_url(bad)
            self.assertIsNone(u, f"{bad} should be blocked")
            self.assertIsNotNone(e)

    def test_parse_and_roundtrip_multi_context_kubeconfig(self):
        sample_yaml = f"""apiVersion: v1
kind: Config
clusters:
- name: prod-shop
  cluster:
    server: https://192.168.10.20:16443
    certificate-authority-data: {FAKE_CA_B64}
- name: staging-lab
  cluster:
    server: https://192.168.10.21:26443
    certificate-authority-data: {FAKE_CA_B64}
contexts:
- name: prod-shop
  context:
    cluster: prod-shop
    user: prod-shop-user
- name: staging-lab
  context:
    cluster: staging-lab
    user: staging-lab-user
current-context: prod-shop
users:
- name: prod-shop-user
  user:
    token: eyJhbGciOiJSUzI1NiJ9.dummy
- name: staging-lab-user
  user:
    client-certificate-data: {FAKE_CERT_B64}
    client-key-data: {FAKE_KEY_B64}
"""
        parsed = M.parse_kubeconfig_multi(sample_yaml)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["name"], "prod-shop")
        self.assertEqual(parsed[0]["token"], "eyJhbGciOiJSUzI1NiJ9.dummy")
        self.assertEqual(parsed[1]["name"], "staging-lab")
        self.assertEqual(parsed[1]["client_cert_data"], FAKE_CERT_B64)
        self.assertEqual(parsed[1]["client_key_data"], FAKE_KEY_B64)

        dumped = M.dump_kubeconfig_yaml(parsed)
        # Ensure output is valid YAML via PyYAML and preserves both entries cleanly
        loaded = yaml.safe_load(dumped)
        self.assertEqual(len(loaded["clusters"]), 2)
        self.assertEqual(len(loaded["contexts"]), 2)
        reparsed = M.parse_kubeconfig_multi(dumped)
        self.assertEqual(len(reparsed), 2)
        self.assertEqual(reparsed[0]["server"], "https://192.168.10.20:16443")
        self.assertEqual(reparsed[1]["client_key_data"], FAKE_KEY_B64)

    def test_parse_incoming_payload_with_server_override(self):
        k3d_kc = f"""apiVersion: v1
kind: Config
clusters:
- cluster:
    certificate-authority-data: {FAKE_CA_B64}
    server: https://0.0.0.0:26443
  name: k3d-staging
contexts:
- context:
    cluster: k3d-staging
    user: admin@k3d-staging
  name: k3d-staging
users:
- name: admin@k3d-staging
  user:
    client-certificate-data: {FAKE_CERT_B64}
    client-key-data: {FAKE_KEY_B64}
"""
        # Without override, 0.0.0.0 is rejected cleanly
        e0, err0 = M.parse_incoming_cluster_payload({"name": "staging", "kubeconfig": k3d_kc})
        self.assertIsNone(e0)
        self.assertIn("0.0.0.0", err0)

        # With override, accepted and normalized under requested name
        e1, err1 = M.parse_incoming_cluster_payload({
            "name": "staging",
            "kubeconfig": k3d_kc,
            "serverOverride": "https://192.168.10.20:26443",
        })
        self.assertIsNone(err1)
        self.assertEqual(e1["name"], "staging")
        self.assertEqual(e1["server"], "https://192.168.10.20:26443")

    def test_generate_onboarding_manifest_is_valid_multi_doc_yaml(self):
        res = M.generate_onboarding_manifest("staging-east", True, "http://host.k3d.internal:30909/api/v1/write")
        self.assertTrue(res["ok"])
        docs = [d for d in yaml.safe_load_all(res["manifestYaml"]) if d]
        kinds = [d["kind"] for d in docs]
        self.assertIn("ServiceAccount", kinds)
        self.assertIn("DaemonSet", kinds)
        self.assertIn("Deployment", kinds)
        self.assertIn("cluster: staging-east", res["manifestYaml"])
        self.assertIn("http://host.k3d.internal:30909/api/v1/write", res["manifestYaml"])
        # Ensure zero Secret read permission in ClusterRole!
        for d in docs:
            if d["kind"] == "ClusterRole" and d["metadata"]["name"] == "headlamp-readonly-viewer":
                for rule in d["rules"]:
                    self.assertNotIn("secrets", rule.get("resources", []))

        res_no_mon = M.generate_onboarding_manifest("edge-lite", False, "http://host.k3d.internal:30909/api/v1/write")
        docs2 = [d for d in yaml.safe_load_all(res_no_mon["manifestYaml"]) if d]
        self.assertNotIn("DaemonSet", [d["kind"] for d in docs2])


class TestClusterMgrHttp(unittest.TestCase):
    def setUp(self):
        self.srv = M.ReusableThreadingHTTPServer(("127.0.0.1", 0), M.ClusterMgrHandler)
        self.port = self.srv.server_address[1]
        self.t = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.t.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def test_csrf_required_on_post_and_manifest_works(self):
        base = f"http://127.0.0.1:{self.port}"
        # Missing CSRF header -> 403
        req_no_csrf = urllib.request.Request(
            base + "/cluster-mgr/manifest",
            data=json.dumps({"clusterName": "staging-east"}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as cm:
            M.DIRECT_OPENER.open(req_no_csrf, timeout=5)
        self.assertEqual(cm.exception.code, 403)

        # With CSRF header -> 200
        req_ok = urllib.request.Request(
            base + "/cluster-mgr/manifest",
            data=json.dumps({"clusterName": "staging-east", "includeMonitoring": True}).encode(),
            headers={"Content-Type": "application/json", "X-KubeSight-Auth": "1"},
            method="POST",
        )
        with M.DIRECT_OPENER.open(req_ok, timeout=5) as r:
            self.assertEqual(r.status, 200)
            body = json.loads(r.read().decode())
            self.assertEqual(body["clusterName"], "staging-east")
            self.assertIn("kubectl apply", body["applyCommand"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
