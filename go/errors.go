package flash

// FlashError describes an SDK operation failure. Code and Stage are stable for
// machine handling. Address is nil when the operation has no known flash offset.
type FlashError struct {
	Code    string      `json:"code"`
	Stage   string      `json:"stage"`
	Message string      `json:"message"`
	Address *int        `json:"address,omitempty"`
	Cleanup *FlashError `json:"cleanup,omitempty"`
	cause   error
}

func (e *FlashError) Error() string { return e.Message }
func (e *FlashError) Unwrap() error { return e.cause }

func hostError(code, stage, message string, cause error) *FlashError {
	return &FlashError{Code: code, Stage: stage, Message: message, cause: cause}
}

func invalidManifest(message string) *FlashError {
	return hostError("manifest.invalid", "prepare", message, nil)
}
