"""Generate a clearly labelled synthetic QA PDF; not a source document."""
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.lib import colors
from reportlab.platypus import Table, TableStyle
from reportlab.lib.utils import ImageReader
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "tmp" / "tests"
OUTPUT.mkdir(parents=True, exist_ok=True)
file = OUTPUT / "fixture.pdf"
pdf = canvas.Canvas(str(file), pagesize=(612, 792))
pdf.setTitle("Local Reader QA - synthetic document")
pdf.setFont("Helvetica", 9)
pdf.setFillColor(colors.HexColor("#879180"))
pdf.drawString(50, 755, "LOCAL READER / SYNTHETIC QA DOCUMENT")
pdf.setFillColor(colors.HexColor("#2b493c"))
pdf.setFont("Helvetica-Bold", 23)
pdf.drawString(50, 706, "A clearer way to read")
pdf.setFont("Helvetica", 11)
for index, line in enumerate([
    "This synthetic report checks text, tables, charts and page preservation.",
    "The company reported revenue growth of 12% in 2025.",
    "Operating margin was 18.5%, while net debt fell by 3 million dollars.",
    "Always compare converted content with the original PDF page."
]):
    pdf.drawString(50, 667-index*20, line)
pdf.setFont("Helvetica-Bold", 15)
pdf.drawString(50, 548, "Quarterly performance")
table = Table([["Quarter", "Revenue", "Margin"], ["Q1", "100", "15%"], ["Q2", "112", "18.5%"], ["Q3", "121", "19%"]], colWidths=[140, 140, 140], rowHeights=28)
table.setStyle(TableStyle([("GRID", (0,0), (-1,-1), .7, colors.HexColor("#b8c4b0")), ("BACKGROUND", (0,0), (-1,0), colors.HexColor("#e8eee1")), ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("TEXTCOLOR", (0,0), (-1,-1), colors.HexColor("#294836")), ("VALIGN", (0,0), (-1,-1), "MIDDLE")]))
table.wrapOn(pdf, 420, 112)
table.drawOn(pdf, 50, 409)
pdf.setFont("Helvetica-Bold", 15)
pdf.drawString(50, 369, "Revenue trend - vector chart")
pdf.setStrokeColor(colors.HexColor("#b6c2af"))
pdf.line(70, 185, 70, 335)
pdf.line(70, 185, 480, 185)
points = [(90, 215), (160, 235), (230, 245), (300, 277), (370, 293), (450, 321)]
pdf.setStrokeColor(colors.HexColor("#588668"))
for a,b in zip(points, points[1:]): pdf.line(*a, *b)
for x,y in points:
    pdf.setFillColor(colors.HexColor("#588668")); pdf.circle(x,y,3,stroke=0,fill=1)
pdf.setFont("Helvetica", 10)
pdf.drawString(72, 162, "Figure 1. Original vector chart must remain visible.")
pdf.drawString(50, 50, "Generated for application validation. All values are fictional.")
pdf.showPage()
pdf.setFillColor(colors.HexColor("#294836"))
pdf.setFont("Helvetica-Bold", 20)
pdf.drawString(50, 729, "Two-column reading order")
left = ["LEFT COLUMN", "First read the left column.", "This is paragraph one.", "Then continue downward.", "Each line belongs to the left.", "The table is on page one.", "The chart is retained there.", "Review dates and percentages.", "Never infer missing values.", "End of the left column."]
right = ["RIGHT COLUMN", "Next read the right column.", "This is paragraph two.", "Annotations should stay attached.", "A deleted quote keeps its note.", "Local files remain on this PC.", "Markdown export includes images.", "Translation is performed offline.", "A backup contains all content.", "End of the right column."]
pdf.setFont("Helvetica", 11)
for index,line in enumerate(left): pdf.drawString(50, 665-index*28, line)
for index,line in enumerate(right): pdf.drawString(322, 665-index*28, line)
pdf.showPage()
image = Image.new("RGB", (1224, 1584), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 27)
bold = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", 43)
draw.text((100, 120), "Scanned page OCR check", font=bold, fill="#294836")
for index,line in enumerate(["This page contains only a raster image.", "Revenue increased by 12% in 2025.", "Net debt fell by 3 million dollars.", "The original image must be preserved.", "OCR output requires manual verification."]):
    draw.text((100, 240+index*62), line, font=font, fill="#294836")
draw.rectangle((110, 650, 1090, 1120), outline="#aebfa4", width=3)
for index,height in enumerate([100,180,240,300]): draw.rectangle((220+index*180, 1080-height, 320+index*180,1080), fill="#99b08b")
pdf.drawImage(ImageReader(image), 0, 0, width=612, height=792)
pdf.save()
print(file)
