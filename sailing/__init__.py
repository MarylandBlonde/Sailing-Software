"""Tools for reading and analysing sailing activities from a Garmin watch."""

from .fit_reader import Sail, TrackPoint, read_sail

__all__ = ["Sail", "TrackPoint", "read_sail"]
