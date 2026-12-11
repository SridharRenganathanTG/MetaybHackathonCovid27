import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNarrations, rejectNarration, templateNarration, type NarrationEvidence } from './narration.ts';

// A capability whose description claims more than its verified screen shows (seen live on the clinic fixture).
const patientRecord: NarrationEvidence = {
	stepId: 's3',
	capability: 'View patient record',
	description: 'Display patient details and visit history',
	purpose: 'Access patient information',
	screen: {
		title: 'Dashboard · CareDesk',
		headings: ['CareDesk', "Today's schedule"],
		elements: [{ role: 'button', name: 'Clinic hours' }, { role: 'table', name: 'Upcoming appointments' }, { role: 'link', name: 'Patients' }],
	},
};

test('the plain line names only what the state check verified', () => {
	const line = templateNarration(patientRecord);
	assert.equal(line, "This is the patient record screen. On screen you can see the Today's schedule section, the Clinic hours button and the Upcoming appointments table.");
	assert.doesNotMatch(line, /visit history|details/);
	assert.equal(templateNarration({ ...patientRecord, capability: 'Billing overview', screen: { title: '', headings: [], elements: [] } }), 'This is the billing overview.');
});

test('specialist lines must be grounded in the evidence', () => {
	assert.equal(rejectNarration("From today's schedule you can see upcoming appointments at a glance and jump into patient records.", patientRecord), undefined);
	assert.match(rejectNarration('This saves clinics 30 hours a week.', patientRecord)!, /number "30"/);
	assert.match(rejectNarration('Upcoming appointments sync in real-time with your calendar.', patientRecord)!, /claim/);
	assert.match(rejectNarration('It is HIPAA compliant and secure for your Patients.', patientRecord)!, /claim/);
	assert.match(rejectNarration('Our pricing for Patients is simple.', patientRecord)!, /claim "pricing"/);
	assert.match(rejectNarration('This is a really great tool for everybody who works here.', patientRecord)!, /names nothing/);
	assert.match(rejectNarration('See https://evil.test for the Patients list.', patientRecord)!, /links/);
	assert.match(rejectNarration('Click Patients to view the patient list and browse existing records.', patientRecord)!, /operate/);
	assert.match(rejectNarration('From here you can click the Patients link to see records.', patientRecord)!, /operate/);
});

test('model replies are parsed per step; bad or unknown lines are dropped', () => {
	const reply = 'Sure! {"lines":[{"stepId":"s3","text":"Today\'s schedule shows upcoming appointments, and Patients takes you to the records."},{"stepId":"zz","text":"Unknown step for Patients."}]}';
	const ok = parseNarrations(reply, [patientRecord]);
	assert.equal(ok.lines.get('s3'), "Today's schedule shows upcoming appointments, and Patients takes you to the records.");
	assert.equal(ok.lines.size, 1);
	const bad = parseNarrations('{"lines":[{"stepId":"s3","text":"Guaranteed 99% uptime for Patients."}]}', [patientRecord]);
	assert.equal(bad.lines.size, 0);
	assert.equal(bad.rejected.length, 1);
	assert.equal(parseNarrations('not json', [patientRecord]).lines.size, 0);
});
