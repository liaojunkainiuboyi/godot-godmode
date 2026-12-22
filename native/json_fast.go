//go:build go1.27 && goexperiment.jsonv2

package main

import jsonv2 "encoding/json/v2"

// The v2 standard library matches JSON names case-sensitively and can
// decode the envelope and nested arguments without intermediate maps.
// Duplicate fields and legacy edge cases stay consistent with JSON.parse.
func init() {
	parseHeader = func(line []byte, h *header) bool {
		if jsonv2.Unmarshal(line, h) == nil && h.Method != "" {
			return true
		}
		*h = header{}
		return legacyHeader(line, h)
	}
	parseParams = func(line []byte, p *toolParams) bool {
		if jsonv2.Unmarshal(line, p) == nil && p.Name != "" {
			return true
		}
		*p = toolParams{}
		return legacyParams(line, p)
	}
}
