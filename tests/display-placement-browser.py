"""Placement regression entry point: regions-v2 replaces the former stacking policy."""
import runpy
from pathlib import Path
runpy.run_path(str(Path(__file__).with_name('regions-browser.py')),run_name='__main__')
