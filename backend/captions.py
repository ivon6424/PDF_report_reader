"""One caption vocabulary for every table/figure decision.

Four independent copies of the caption pattern used to drift apart: a table
captioned "Fig. 4:" was invisible to both table builders because only
"Exhibit/FIGURE/Table" were accepted. Anything that needs to recognise a
figure or table caption imports it from here.
"""
import re

CAPTION = re.compile(r'^\s*(?:figure|fig\.?|exhibit|chart|table)\s*\d+\s*[:.：]', re.I)
CHINESE = re.compile(r'^\s*[图表]\s*\d+\s*[:.：]', re.I)
FIGURE = re.compile(r'^\s*(?:figure|fig\.?|exhibit|chart|图)\s*\d+\s*[:.：]', re.I)
TABLE = re.compile(r'^\s*(?:table|表)\s*\d+\s*[:.：]', re.I)


def is_caption(value):
    return bool(CAPTION.match(value or '') or CHINESE.match(value or ''))


def is_figure(value):
    return bool(FIGURE.match(value or ''))


def is_numbered_heading(value):
    """Figure/table style marker without the trailing separator requirement."""
    return bool(re.match(r'^\s*(?:figure|fig\.?|exhibit|chart|table)\s*\d+\b', value or '', re.I))
