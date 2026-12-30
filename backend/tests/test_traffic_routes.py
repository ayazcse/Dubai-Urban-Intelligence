import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse

from fastapi import HTTPException

import main


class FakeHTTPResponse:
    def __init__(self, payload):
        self.payload = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return self.payload


def route_request():
    return main.TrafficRouteRequest(
        origin_lat=25.0800,
        origin_lon=55.1396,
        destination_lat=25.0950,
        destination_lon=55.1550,
    )


class TrafficRouteTests(unittest.TestCase):
    def setUp(self):
        self.payload = {
            "routes": [
                {
                    "summary": {
                        "lengthInMeters": 4200,
                        "travelTimeInSeconds": 510,
                        "trafficDelayInSeconds": 65,
                        "departureTime": "2026-12-30T17:00:00+04:00",
                        "arrivalTime": "2026-12-30T17:08:30+04:00",
                    },
                    "legs": [
                        {"points": [
                            {"latitude": 25.0800, "longitude": 55.1396},
                            {"latitude": 25.0870, "longitude": 55.1470},
                            {"latitude": 25.0950, "longitude": 55.1550},
                        ]}
                    ],
                }
            ]
        }

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_route_uses_traffic_and_returns_geojson(self):
        captured = {}

        def fake_urlopen(request, timeout):
            captured["url"] = request.full_url
            captured["timeout"] = timeout
            return FakeHTTPResponse(self.payload)

        with patch.object(main.urllib.request, "urlopen", side_effect=fake_urlopen):
            result = main.calculate_live_traffic_route(route_request())

        query = parse_qs(urlparse(captured["url"]).query)
        self.assertEqual(query["traffic"], ["true"])
        self.assertEqual(query["travelMode"], ["car"])
        self.assertEqual(query["maxAlternatives"], ["2"])
        self.assertEqual(captured["timeout"], 20)
        self.assertEqual(result["data_mode"], "traffic_aware_route_estimate")
        self.assertEqual(result["route_count"], 1)
        self.assertEqual(result["routes"][0]["geometry"]["type"], "LineString")
        self.assertEqual(result["routes"][0]["distance_km"], 4.2)
        self.assertEqual(result["routes"][0]["traffic_delay_seconds"], 65)
        self.assertEqual(len(result["routes"][0]["geometry"]["coordinates"]), 3)

    @patch.dict(os.environ, {}, clear=True)
    def test_missing_key_returns_service_unavailable(self):
        with self.assertRaises(HTTPException) as raised:
            main.calculate_live_traffic_route(route_request())
        self.assertEqual(raised.exception.status_code, 503)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_equal_points_are_rejected(self):
        request = main.TrafficRouteRequest(
            origin_lat=25.08, origin_lon=55.1396,
            destination_lat=25.08, destination_lon=55.1396,
        )
        with self.assertRaises(HTTPException) as raised:
            main.calculate_live_traffic_route(request)
        self.assertEqual(raised.exception.status_code, 400)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_points_outside_dubai_pilot_are_rejected(self):
        request = main.TrafficRouteRequest(
            origin_lat=25.08, origin_lon=55.1396,
            destination_lat=25.20, destination_lon=56.20,
        )
        with self.assertRaises(HTTPException) as raised:
            main.calculate_live_traffic_route(request)
        self.assertEqual(raised.exception.status_code, 400)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_provider_auth_error_is_not_leaked(self):
        error = HTTPError("https://api.tomtom.com/", 403, "Forbidden", {}, io.BytesIO(b"secret"))
        with patch.object(main.urllib.request, "urlopen", side_effect=error):
            with self.assertRaises(HTTPException) as raised:
                main.calculate_live_traffic_route(route_request())
        self.assertEqual(raised.exception.status_code, 502)
        self.assertNotIn("test-key", raised.exception.detail)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_provider_timeout_maps_to_gateway_timeout(self):
        with patch.object(main.urllib.request, "urlopen", side_effect=URLError("timeout")):
            with self.assertRaises(HTTPException) as raised:
                main.calculate_live_traffic_route(route_request())
        self.assertEqual(raised.exception.status_code, 504)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_empty_provider_route_is_rejected(self):
        with patch.object(main.urllib.request, "urlopen", return_value=FakeHTTPResponse({"routes": []})):
            with self.assertRaises(HTTPException) as raised:
                main.calculate_live_traffic_route(route_request())
        self.assertEqual(raised.exception.status_code, 502)


if __name__ == "__main__":
    unittest.main()


class FakeTileResponse:
    def __init__(self, payload, content_type="image/png"):
        self.payload = payload
        self.headers = {"Content-Type": content_type}

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return self.payload


class TrafficTileTests(unittest.TestCase):
    def setUp(self):
        with main._TOMTOM_TILE_CACHE_LOCK:
            main._TOMTOM_TILE_CACHE.clear()

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_tile_returns_png_and_uses_secure_header_auth(self):
        captured = {}
        png = b"\x89PNG\r\n\x1a\n-test-tile"

        def fake_urlopen(request, timeout):
            captured["url"] = request.full_url
            captured["headers"] = request.headers
            captured["timeout"] = timeout
            return FakeTileResponse(png)

        with patch.object(main.urllib.request, "urlopen", side_effect=fake_urlopen):
            response = main.tomtom_traffic_flow_tile(14, 9860, 6230, "dark")

        self.assertEqual(response.body, png)
        self.assertEqual(response.media_type, "image/png")
        self.assertEqual(captured["headers"].get("Tomtom-api-key"), "test-key")
        self.assertIn("apiVersion=2", captured["url"])
        self.assertIn("style=dark", captured["url"])
        self.assertEqual(response.headers["X-Traffic-Cache"], "MISS")

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_tile_cache_avoids_duplicate_provider_request(self):
        png = b"\x89PNG\r\n\x1a\n-cached"
        with patch.object(main.urllib.request, "urlopen", return_value=FakeTileResponse(png)) as request:
            first = main.tomtom_traffic_flow_tile(14, 9860, 6230, "dark")
            second = main.tomtom_traffic_flow_tile(14, 9860, 6230, "dark")
        self.assertEqual(request.call_count, 1)
        self.assertEqual(first.body, second.body)
        self.assertEqual(second.headers["X-Traffic-Cache"], "HIT")

    def test_invalid_tile_coordinates_are_rejected(self):
        with self.assertRaises(HTTPException) as raised:
            main.tomtom_traffic_flow_tile(3, 0, 0, "dark")
        self.assertEqual(raised.exception.status_code, 400)

    @patch.dict(os.environ, {"TOMTOM_API_KEY": "test-key"})
    def test_invalid_image_content_type_is_rejected(self):
        with patch.object(main.urllib.request, "urlopen", return_value=FakeTileResponse(b"not-png", "application/json")):
            with self.assertRaises(HTTPException) as raised:
                main.tomtom_traffic_flow_tile(14, 9860, 6230, "dark")
        self.assertEqual(raised.exception.status_code, 502)

