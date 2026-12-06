#!/usr/bin/env python
"""Project-root entry point for Django management commands."""
import os
import sys
from pathlib import Path


DJANGO_PROJECT_DIR = Path(__file__).resolve().parent / "config"
sys.path.insert(0, str(DJANGO_PROJECT_DIR))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")


def main():
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            "Couldn't import Django. Install the project requirements first."
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()