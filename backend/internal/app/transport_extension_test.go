package app

import (
	"net/http"
	"net/url"
	"testing"

	"infinite-canvas/backend/internal/generation"
)

func TestAppReceiptPortForwardsOnlyOptedInTransportObservations(t *testing.T) {
	var observed int
	service := &Service{extensions: Extensions{
		ShouldObserveTransport: func(req *http.Request) bool { return req.URL.Host == "api.example" },
		ShouldCaptureTransportRequestBody: func(req *http.Request) bool {
			return req.Method == http.MethodPost
		},
		ObserveTransport: func(generation.TransportObservation) { observed++ },
	}}
	port := appReceiptPort{service: service}
	apiURL, _ := url.Parse("https://api.example/v1/videos")
	otherURL, _ := url.Parse("https://other.example/v1/chat")
	apiRequest := &http.Request{Method: http.MethodPost, URL: apiURL}
	otherRequest := &http.Request{Method: http.MethodPost, URL: otherURL}
	if !port.CaptureRequestBody(apiRequest) || port.CaptureRequestBody(otherRequest) {
		t.Fatal("request body capture did not honor the optional filter")
	}
	port.Observe(generation.TransportObservation{Request: apiRequest})
	port.Observe(generation.TransportObservation{Request: otherRequest})
	if observed != 1 {
		t.Fatalf("observer received %d requests, want exactly the matching API request", observed)
	}
}

func TestAppReceiptPortLeavesLocalRuntimeWithoutObserver(t *testing.T) {
	port := appReceiptPort{service: &Service{}}
	req := &http.Request{Method: http.MethodPost, URL: &url.URL{Scheme: "https", Host: "api.example"}}
	if port.CaptureRequestBody(req) {
		t.Fatal("local runtime unexpectedly opted into request-body capture")
	}
	port.Observe(generation.TransportObservation{Request: req})
}
