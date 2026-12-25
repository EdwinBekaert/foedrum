# pytest JUnit XML, recorded once

`report.xml` is what pytest 8.3.5 (Python 3.13.5, default `junit_family`, no option but the report's path) wrote on Linux, run by hand once:

```bash
python3 -m pytest .foedrum/tmp/611/pytest --junit-xml=test/fixtures/pytest-junit/report.xml
```

After the run, the machine's name in `hostname` was replaced by `host`, and `.foedrum/tmp/611/pytest/` was cut from the paths in the failure texts.

To record it again, write an empty `[pytest]` section into `.foedrum/tmp/611/pytest/pytest.ini`, the file below into `tests/test_add.py` beside it, and run the command above.

```python
import pytest


def add(a, b):
    return 0


def test_sum():
    assert add(1, 2) == 3


def test_raises_an_assertion_error():
    raise AssertionError("the sum is wrong")


def test_raises_a_value_error():
    raise ValueError("no sum")


def test_value_error_quoting_an_assert():
    raise ValueError("assert 1 == 2")


def test_value_error_quoting_an_assert_on_a_later_line():
    raise ValueError("no sum\nassert 1 == 2")


def test_assert_quoting_a_load_error():
    assert "ImportError: cannot import name 'add'" == ""


@pytest.fixture
def broken_teardown():
    yield
    raise RuntimeError("the teardown broke")


def test_assert_and_teardown_error(broken_teardown):
    assert add(2, 2) == 4


class TestAdd:
    def test_zero(self):
        assert add(0, 1) == 1
```
