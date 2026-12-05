"""Geographic helpers used by report services."""

from math import asin, cos, radians, sin, sqrt


def distance_metres(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return the great-circle distance between two coordinates using Haversine."""
    earth_radius_metres = 6_371_000
    lat_delta = radians(lat2 - lat1)
    lon_delta = radians(lon2 - lon1)
    value = sin(lat_delta / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(lon_delta / 2) ** 2
    return 2 * earth_radius_metres * asin(sqrt(value))
