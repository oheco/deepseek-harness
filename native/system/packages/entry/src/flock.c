/*
 * Node-API v8 binding for asynchronous flock(LOCK_EX | LOCK_NB) and OHOS renameat2.
 * The caller owns fd through completion; this module never opens, duplicates,
 * closes, or explicitly unlocks it. The callback receives zero or a positive
 * errno; JavaScript owns the promise and syscall error construction.
 */

#ifdef __OHOS__
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#endif

#include <node_api.h>
#include <errno.h>
#include <limits.h>
#include <stdlib.h>
#include <sys/file.h>

typedef struct {
  napi_env env;
  napi_ref callback;
  napi_async_work work;
  napi_async_cleanup_hook_handle cleanup;
  int fd;
  int error;
  bool closing;
} system_request;

static void check_status(napi_status status, const char *message) {
  if (status != napi_ok) {
    napi_fatal_error("system", NAPI_AUTO_LENGTH, message, NAPI_AUTO_LENGTH);
  }
}

static void release_request(system_request *request) {
  if (request->callback != NULL) {
    (void)napi_delete_reference(request->env, request->callback);
  }
  if (request->work != NULL) {
    (void)napi_delete_async_work(request->env, request->work);
  }
  if (request->cleanup != NULL) {
    (void)napi_remove_async_cleanup_hook(request->cleanup);
  }
  free(request);
}

static napi_value throw_setup_error(napi_env env, napi_status status,
                                   const char *code, const char *message) {
  if (status != napi_pending_exception) {
    status = napi_throw_error(env, code, message);
    bool pending;
    /* Error construction can fail with both generic_failure and a JS exception. */
    check_status(napi_is_exception_pending(env, &pending), "Cannot inspect setup exception");
    if (!pending && status != napi_pending_exception) check_status(status, message);
  }
  return NULL;
}

static void execute_lock(napi_env env, void *data) {
  (void)env;
  system_request *request = data;
  request->error = flock(request->fd, LOCK_EX | LOCK_NB) == 0 ? 0 : errno;
}

static void complete_request(napi_env env, napi_status status, void *data) {
  system_request *request = data;
  if (env != NULL && !request->closing) {
    napi_value callback;
    napi_value receiver;
    napi_value result;
    check_status(status, "Async work did not complete");
    check_status(napi_get_reference_value(env, request->callback, &callback),
                 "Cannot retrieve callback");
    check_status(napi_get_undefined(env, &receiver), "Cannot create receiver");
    check_status(napi_create_int32(env, request->error, &result),
                 "Cannot create syscall result");
    status = napi_call_function(env, receiver, callback, 1, &result, NULL);
  } else {
    status = napi_ok;
  }
  release_request(request);
  /* Node's async-work dispatcher reports callback exceptions and handles termination. */
  if (status != napi_pending_exception) {
    check_status(status, "Cannot invoke callback");
  }
}

static void cleanup_request(napi_async_cleanup_hook_handle handle, void *data) {
  (void)handle;
  system_request *request = data;
  request->closing = true;
  /*
   * Running work cannot be cancelled. The hook keeps the environment alive
   * until completion releases both the work and this hook; it never frees
   * memory that the execution thread can still access.
   */
  (void)napi_cancel_async_work(request->env, request->work);
}

static napi_value queue_request(napi_env env, system_request *request, napi_value callback,
                                const char *operation, napi_async_execute_callback execute) {
  request->env = env;
  const char *code = execute == execute_lock ? "ERR_FLOCK_ASYNC_WORK" : "ERR_RENAME_ASYNC_WORK";
  napi_status status = napi_create_reference(env, callback, 1, &request->callback);
  if (status != napi_ok) {
    release_request(request);
    return throw_setup_error(env, status, code, "Cannot retain callback");
  }
  napi_value name;
  status = napi_create_string_utf8(env, operation, NAPI_AUTO_LENGTH, &name);
  if (status == napi_ok) {
    status = napi_create_async_work(env, NULL, name, execute, complete_request,
                                   request, &request->work);
  }
  if (status != napi_ok) {
    release_request(request);
    return throw_setup_error(env, status, code, "Cannot create async work");
  }
  status = napi_add_async_cleanup_hook(env, cleanup_request, request, &request->cleanup);
  if (status != napi_ok) {
    release_request(request);
    return throw_setup_error(env, status, code, "Cannot register environment cleanup");
  }
  status = napi_queue_async_work(env, request->work);
  if (status != napi_ok) {
    /* Queue failure schedules no completion callback. */
    release_request(request);
    return throw_setup_error(env, status, code, "Cannot queue async work");
  }
  return NULL;
}

static napi_value try_lock(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  double fd;
  napi_status status = napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (status != napi_ok) {
    return throw_setup_error(env, status, "ERR_FLOCK_ASYNC_WORK", "Cannot read flock arguments");
  }
  if (argc < 1 || napi_get_value_double(env, argv[0], &fd) != napi_ok) {
    (void)napi_throw_type_error(env, NULL, "fd must be a number");
    return NULL;
  }
  if (!(fd >= INT_MIN && fd <= INT_MAX) || fd != (int)fd) {
    (void)napi_throw_range_error(env, NULL, "fd must be a signed C int");
    return NULL;
  }
  napi_valuetype callback_type;
  if (argc < 2 || napi_typeof(env, argv[1], &callback_type) != napi_ok ||
      callback_type != napi_function) {
    (void)napi_throw_type_error(env, NULL, "callback must be a function");
    return NULL;
  }

  system_request *request = calloc(1, sizeof(*request));
  if (request == NULL) {
    (void)napi_throw_error(env, "ENOMEM", "Cannot allocate flock async work");
    return NULL;
  }
  request->fd = (int)fd;
  return queue_request(env, request, argv[1], "flock", execute_lock);
}

#ifdef __OHOS__
/* Both UTF-8 paths live in the request until the worker and cleanup hook finish. */
typedef struct {
  system_request base;
  char *target;
  char source[];
} rename_request;

static void execute_rename(napi_env env, void *data) {
  (void)env;
  rename_request *request = data;
  int result = renameat2(AT_FDCWD, request->source, AT_FDCWD, request->target, RENAME_NOREPLACE);
  request->base.error = result == 0 ? 0 : errno;
}

static napi_value rename_no_replace(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_status status = napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (status != napi_ok) {
    return throw_setup_error(env, status, "ERR_RENAME_ASYNC_WORK", "Cannot read renameat2 arguments");
  }
  size_t lengths[2];
  napi_valuetype callback_type;
  if (argc < 3 || napi_get_value_string_utf8(env, argv[0], NULL, 0, &lengths[0]) != napi_ok ||
      napi_get_value_string_utf8(env, argv[1], NULL, 0, &lengths[1]) != napi_ok ||
      napi_typeof(env, argv[2], &callback_type) != napi_ok || callback_type != napi_function) {
    (void)napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", "Expected two path strings and a callback");
    return NULL;
  }
  const size_t overhead = sizeof(rename_request) + 2;
  if (lengths[0] > SIZE_MAX - overhead || lengths[1] > SIZE_MAX - overhead - lengths[0]) {
    (void)napi_throw_range_error(env, "ERR_OUT_OF_RANGE", "Path lengths overflow");
    return NULL;
  }
  rename_request *request = calloc(1, overhead + lengths[0] + lengths[1]);
  if (request == NULL) {
    (void)napi_throw_error(env, "ENOMEM", "Cannot allocate renameat2 async work");
    return NULL;
  }
  request->target = request->source + lengths[0] + 1;
  for (size_t i = 0; i < 2; i++) {
    char *path = i == 0 ? request->source : request->target;
    size_t written;
    status = napi_get_value_string_utf8(env, argv[i], path, lengths[i] + 1, &written);
    if (status != napi_ok || written != lengths[i]) {
      free(request);
      return throw_setup_error(env, status, "ERR_RENAME_ASYNC_WORK", "Cannot copy renameat2 path");
    }
    if (memchr(path, '\0', written) != NULL) {
      free(request);
      (void)napi_throw_type_error(env, "ERR_INVALID_ARG_VALUE", "Paths must not contain NUL bytes");
      return NULL;
    }
  }
  return queue_request(env, &request->base, argv[2], "renameat2", execute_rename);
}
#endif

NAPI_MODULE_INIT() {
  napi_value function;
  if (napi_create_function(env, "tryLock", NAPI_AUTO_LENGTH, try_lock,
                           NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "tryLock", function) != napi_ok) {
    return NULL;
  }
#ifdef __OHOS__
  if (napi_create_function(env, "renameNoReplace", NAPI_AUTO_LENGTH, rename_no_replace,
                           NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "renameNoReplace", function) != napi_ok) {
    return NULL;
  }
#endif
  return exports;
}
