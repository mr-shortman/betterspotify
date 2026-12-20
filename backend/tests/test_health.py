from fastapi.testclient import TestClient


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_unknown_api_path_is_404(client: TestClient) -> None:
    assert client.get("/api/does-not-exist").status_code == 404


def test_errors_use_uniform_shape(client: TestClient) -> None:
    body = client.get("/api/does-not-exist").json()
    assert body == {"error": {"code": "not_found", "message": "Not Found"}}
