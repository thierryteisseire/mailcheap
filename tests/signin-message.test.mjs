import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGNIN_NOT_ALLOWED, getSigninNotAllowedMessage, getSignupError } from "../lib/auth.js";

test("a refused sign-in names the address to ask for an account, when the server has one", () => {
	assert.equal(
		getSigninNotAllowedMessage({ SIGNIN_CONTACT_EMAIL: "accounts@example.com" }),
		"This email can't sign in to this server. Ask accounts@example.com for an account."
	);
	assert.equal(getSigninNotAllowedMessage({}), "This email can't sign in to this server. Ask its admin to add it to ALLOWED_EMAILS.");
	assert.equal(
		getSigninNotAllowedMessage({ SIGNIN_CONTACT_EMAIL: "not an address" }),
		"This email can't sign in to this server. Ask its admin to add it to ALLOWED_EMAILS."
	);
});

test("the Google callback's refusal code reads the same message as the code form", () => {
	const previous = process.env.SIGNIN_CONTACT_EMAIL;
	try {
		process.env.SIGNIN_CONTACT_EMAIL = "accounts@example.com";
		assert.equal(getSignupError(SIGNIN_NOT_ALLOWED), getSigninNotAllowedMessage());
		delete process.env.SIGNIN_CONTACT_EMAIL;
		assert.equal(getSignupError(SIGNIN_NOT_ALLOWED), getSigninNotAllowedMessage());
		assert.equal(getSignupError("unknown"), null);
	} finally {
		if (previous === undefined) delete process.env.SIGNIN_CONTACT_EMAIL;
		else process.env.SIGNIN_CONTACT_EMAIL = previous;
	}
});
