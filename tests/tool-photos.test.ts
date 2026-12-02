import { describe, it, expect } from 'vitest'
import { photoRefusal, photoPath, ownsPath, PHOTO_MAX_BYTES } from '@/lib/tool-photos'

describe('what can be uploaded as a tool photo', () => {
  it('takes JPEG, PNG and WebP', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) expect(photoRefusal({ type, size: 1000 })).toBe(null)
  })
  it('refuses other files', () => {
    expect(photoRefusal({ type: 'application/pdf', size: 1000 })).toMatch(/JPEG, PNG or WebP/)
    expect(photoRefusal({ type: 'image/svg+xml', size: 1000 })).toMatch(/JPEG, PNG or WebP/)   // SVG can carry script
  })
  it('refuses empty and oversized files, and no file', () => {
    expect(photoRefusal({ type: 'image/jpeg', size: 0 })).toMatch(/empty/)
    expect(photoRefusal({ type: 'image/jpeg', size: PHOTO_MAX_BYTES + 1 })).toMatch(/too large/)
    expect(photoRefusal(null)).toMatch(/Choose/)
  })
})

describe('where photos are kept', () => {
  it('files each photo under its company and asset', () => {
    expect(photoPath('org1', 'a1', 'image/png', 'abc')).toBe('org1/a1/abc.png')
    expect(photoPath('org1', 'a1', 'image/jpeg', 'abc')).toBe('org1/a1/abc.jpg')
  })
  it('only treats a path as ours when it sits under our company (and asset)', () => {
    expect(ownsPath('org1/a1/x.jpg', 'org1', 'a1')).toBe(true)
    expect(ownsPath('org1/a2/x.jpg', 'org1', 'a1')).toBe(false)
    expect(ownsPath('org2/a1/x.jpg', 'org1')).toBe(false)
    expect(ownsPath('org10/a1/x.jpg', 'org1')).toBe(false)   // a prefix of the id is not the id
    expect(ownsPath(null, 'org1')).toBe(false)
  })
})
