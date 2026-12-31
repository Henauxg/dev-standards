# Writing tests

These rules apply to the tests of every language, from unit tests to tests that click in a window. A test must give the same result on every run: on a fast computer or a busy one, alone or beside other tests. A test that sometimes fails on the same code is flaky.

The Rust standard has more rules for [tests in Rust](rust/implementation.md#tests). [window_tests/](window_tests/README.md) explains how to hide the windows that a test opens.

## Wait for the exact result

These rules apply when the program handles an action in the background. If a function returns its result directly, check that result once.

- After an action, wait until the program shows or returns the exact result that you expect. Do not read the result only once, because the program may not have reacted yet.
- Do not wait for a fixed time before you check. The time is too short on a busy computer, and wasted on a fast one. A short pause is allowed between two reads in a loop that waits for the result. A pause is also allowed as part of the input, such as the time between two taps that must not count as a double tap. Use such a pause only if a longer one gives the same result, because a busy computer can make it longer.
- Do not assume that a value is final because it has stopped changing. It can be the old value, if the program has not reacted yet.
- If the result can look the same as before the action, wait for a sign that the program has handled this action. If there is none, add one to the program, such as a counter of the handled actions. Read the counter before the action, then wait until it has increased. A mark such as `aria-busy` is enough only if the program sets it before the action returns. Otherwise, the test can find the mark missing before the work starts.
- Give each wait a time limit that is long enough for a busy computer. Only a failing test waits that long.
- If the result can no longer come, for example because the program has exited, fail at once and print its output.

| Avoid | Write |
| --- | --- |
| Click "Save", wait for one second, check that the title is "Silver Tale". | Click "Save", wait until the title is "Silver Tale". |
| Choose a filter, wait until the list stops changing, read its first row. | Choose a filter, wait until the first row is "Page 17". |

## Check that nothing happens

A fixed wait does not show that nothing happens, because the program may react just after it. Use one of these methods:

- Wait for a sign that the program has handled the action, such as the counter described above. Then check that nothing else changed.
- Do a second action that the program handles after the first one, and wait for its result. Then check that the first action had no effect. This works only if the program handles both in order, for example in the same queue.
- In a unit test, use a fake clock: a clock that the test moves forward itself, without waiting. For example, to check that a cancelled save never happens, cancel it, move the clock past the delay of the save, let the program run the work that is now due, then check that there is no file. Rust has `tokio::time::pause` and `tokio::time::advance`, and Deno has `FakeTime` in `@std/testing`.

## Control slow work and time

- To test what happens during slow work, make the work wait for the test. Do not try to act before the work ends. For example, to test a "Stop" button, let the work read from a fake server that answers only when the test tells it to:
  1. Start the work, and wait until the server has received the request.
  2. Press "Stop", and wait until the program shows that it has handled it.
  3. Let the server answer, and wait until the program shows that the work has ended. Then check that the work did not continue, for example that it saved no file.

  In a unit test, the work can wait for a channel or a promise instead. A normal file lock is not enough: on Windows the read fails, and on Linux and macOS most programs ignore the lock.
- Test the order of events and the delays in unit tests, with a fake clock or with events that the test sends itself. In a test that uses the interface, check the normal case.
- Do not depend on the current date, on random values without a fixed seed, or on the order of a hash map or a folder listing.

## Make each test independent

- Each test must pass alone and in any order.
- Give each test its own temporary folders and data. Let the system choose a free port, by listening on port 0.
- Tests can share a program that is slow to start. Each test must then first set the state that it needs, such as the open page, the filter, the selection and the scroll position. It must not rely on the state that an earlier test leaves, because one failure then causes others.
- Do not run fewer tests at once to make a test pass. It would still fail on a busy computer. Tests can run one after the other if they need something that exists only once, such as a phone.

## Print the state of the program when a check fails

Print the expected result, the actual one, and what the program showed or logged at that moment. A failure that is rare may not come back when you look for it.

## Fix a flaky test

Assume that the program has a bug until you know the cause. If the test passes when you run it again, you still do not know the cause.

1. Copy the output of the failure before you run the test again.
2. Find out whether the program was late or wrong. If it still showed the wrong result when a long time limit ended, it probably has a bug. If it was only late, measure how long correct work takes on a busy computer.
3. Make the failure happen on purpose. Hold the slow work, send the events in the suspected order, or repeat the test on a busy computer.
4. Fix the cause:
   - If the test is wrong, correct it with the rules above.
   - If the program is wrong, look for a state that is stored in two places, or for a step that uses a value that it read before a wait. Change the design so that the wrong order cannot happen, instead of adding a delay. If the user has not agreed to this design change, ask first.
5. Check that the failure from step 3 no longer happens. Then run the test suite that contains the test at least three times, while another program, such as a build, keeps the processor busy.

Do not hide the failure with a retry, a longer wait or a slower action, and do not disable the test. Raise a time limit only if you measured that correct work takes longer than the limit.

If you cannot fix the test now, tell the user. If the project has a to-do list, add the name of the test, the lines of the output that show the failure, and what you found. Leave out home paths and other private information.
