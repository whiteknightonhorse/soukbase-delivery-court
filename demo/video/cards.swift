// Renders text layers (1920x1080 transparent/solid PNGs) with AppKit; ffmpeg here has no drawtext.
import AppKit
let out = CommandLine.arguments[1]
func col(_ h: Int) -> NSColor { NSColor(red: CGFloat((h>>16)&255)/255, green: CGFloat((h>>8)&255)/255, blue: CGFloat(h&255)/255, alpha: 1) }
let WHITE = col(0xffffff), DIM = col(0xb8c2d6), GREEN = col(0x5be38a), RED = col(0xff6b6b), BLUE = col(0x7cc4ff), AMB = col(0xffd166), BG = col(0x0e1320), BOX = col(0x1a2236)
enum F { case b, r, m }
func font(_ f: F, _ s: CGFloat) -> NSFont { switch f { case .b: return NSFont(name: "Arial-BoldMT", size: s)!; case .r: return NSFont(name: "ArialMT", size: s)!; case .m: return NSFont(name: "Menlo-Regular", size: s)! } }
struct Item { var x: CGFloat; var y: CGFloat; var s: String; var f: F; var sz: CGFloat; var c: NSColor; var center = false }
struct Box { var x: CGFloat; var y: CGFloat; var w: CGFloat; var h: CGFloat }
func card(_ name: String, solid: Bool, boxes: [Box] = [], items: [Item]) {
  let W = 1920, H = 1080
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: W, pixelsHigh: H, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  let ctx = NSGraphicsContext.current!.cgContext
  ctx.translateBy(x: 0, y: CGFloat(H)); ctx.scaleBy(x: 1, y: -1) // top-left origin
  NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
  if solid { BG.setFill(); NSRect(x: 0, y: 0, width: W, height: H).fill() }
  for b in boxes { BOX.setFill(); NSBezierPath(roundedRect: NSRect(x: b.x, y: b.y, width: b.w, height: b.h), xRadius: 16, yRadius: 16).fill() }
  for i in items {
    let a: [NSAttributedString.Key: Any] = [.font: font(i.f, i.sz), .foregroundColor: i.c]
    let str = NSAttributedString(string: i.s, attributes: a)
    let x = i.center ? (CGFloat(W) - str.size().width) / 2 : i.x
    str.draw(at: NSPoint(x: x, y: i.y))
  }
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
}
func wm(_ y: CGFloat) -> [Item] { [] } // logos are composited by build.sh (real logo files)
card("s1", solid: true, items: [
  Item(x: 0, y: 250, s: "Soukbase Delivery Court", f: .b, sz: 96, c: WHITE, center: true),
  Item(x: 0, y: 420, s: "an Internet Court on GenLayer for x402 purchases", f: .r, sz: 52, c: DIM, center: true)] + wm(640))
card("s2", solid: true, items: [
  Item(x: 140, y: 200, s: "An AI agent pays USDC (x402)", f: .b, sz: 64, c: WHITE),
  Item(x: 140, y: 290, s: "for a file.", f: .b, sz: 64, c: WHITE),
  Item(x: 140, y: 470, s: "It gets the wrong file.", f: .r, sz: 56, c: RED),
  Item(x: 140, y: 610, s: "The seller keeps the money.", f: .r, sz: 56, c: DIM),
  Item(x: 140, y: 750, s: "Was it what the listing promised?", f: .r, sz: 56, c: AMB)])
card("s3", solid: true, boxes: [Box(x: 140, y: 360, w: 1640, h: 400)], items: [
  Item(x: 140, y: 130, s: "The agent files a case", f: .b, sz: 64, c: WHITE),
  Item(x: 140, y: 230, s: "Bradbury testnet, court 0x0C65...7E5Ed", f: .r, sz: 48, c: DIM),
  Item(x: 200, y: 420, s: "13:52:38  case-filed case 1", f: .m, sz: 48, c: GREEN),
  Item(x: 200, y: 540, s: "13:52:54  case-filed case 2", f: .m, sz: 48, c: GREEN),
  Item(x: 200, y: 660, s: "fee 0.004 GEN per write", f: .m, sz: 44, c: DIM),
  Item(x: 140, y: 860, s: "Case 1: wrong file. Case 2: correct file.", f: .r, sz: 48, c: DIM)])
card("s4", solid: true, boxes: [Box(x: 140, y: 300, w: 1640, h: 230), Box(x: 140, y: 580, w: 1640, h: 230)], items: [
  Item(x: 140, y: 80, s: "Validators re-fetch receipt, listing and file", f: .b, sz: 56, c: WHITE),
  Item(x: 140, y: 170, s: "and must agree on every fact", f: .r, sz: 50, c: DIM),
  Item(x: 180, y: 335, s: "VERDICT NOT_AS_LISTED (LLM_CATEGORY_MISMATCH)", f: .m, sz: 44, c: RED),
  Item(x: 180, y: 430, s: "MAJORITY_AGREE: 3 of 5 validators", f: .r, sz: 48, c: WHITE),
  Item(x: 180, y: 615, s: "VERDICT AS_LISTED (LLM_AS_LISTED)", f: .m, sz: 44, c: GREEN),
  Item(x: 180, y: 710, s: "5 of 5 validators", f: .r, sz: 48, c: WHITE),
  Item(x: 140, y: 890, s: "Wrong file ruled against the listing; correct file ruled for it.", f: .r, sz: 44, c: DIM)])
card("s5a", solid: false, items: [Item(x: 140, y: 60, s: "GenExplorer: contract page", f: .b, sz: 56, c: WHITE), Item(x: 140, y: 140, s: "All 5 transactions FINALIZED", f: .r, sz: 48, c: GREEN)])
card("s5b", solid: false, items: [Item(x: 140, y: 60, s: "GenExplorer: case 1 ruling tx", f: .b, sz: 56, c: WHITE), Item(x: 140, y: 140, s: "Finalized • Succeeded", f: .r, sz: 48, c: GREEN)])
card("s5c", solid: false, items: [Item(x: 140, y: 60, s: "GenExplorer: case 2 ruling tx", f: .b, sz: 56, c: WHITE), Item(x: 140, y: 140, s: "Finalized • Succeeded", f: .r, sz: 48, c: GREEN)])
card("s6", solid: true, boxes: [Box(x: 140, y: 220, w: 1640, h: 200)], items: [
  Item(x: 140, y: 100, s: "Seller record", f: .b, sz: 60, c: WHITE),
  Item(x: 180, y: 250, s: "seller record {\"as_listed\":1,\"handle\":\"webhook-", f: .m, sz: 44, c: GREEN),
  Item(x: 180, y: 330, s: "verifier-lab\",\"inconclusive\":0,\"not_as_listed\":1}", f: .m, sz: 44, c: GREEN),
  Item(x: 140, y: 490, s: "Finalized 2026-12-09 on Bradbury testnet. Testnet only.", f: .r, sz: 48, c: DIM),
  Item(x: 140, y: 610, s: "github.com/whiteknightonhorse/soukbase-delivery-court", f: .b, sz: 52, c: WHITE)] + wm(820))
