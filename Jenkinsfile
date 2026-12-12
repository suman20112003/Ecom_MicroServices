
pipeline {
    agent any

    tools {
        nodejs 'NodeJS-22'
    }

    stages {

        stage('Verify Environment') {
            steps {
                sh '''
                    echo "Node.js version:"
                    node --version

                    echo "NPM version:"
                    npm --version

                    echo "Docker version:"
                    docker --version

                    echo "Docker Compose version:"
                    docker compose version
                '''
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Installing $service dependencies"
                        cd "$WORKSPACE/$service"
                        npm ci
                    done
                '''
            }
        }

        stage('Integration Tests') {
            steps {
                sh 'node scripts/test.js'
            }
        }

        stage('Build Docker Images') {
            steps {
                sh '''
                    for service in auth-service order-service payment-service frontend; do
                        echo "Building Docker image for $service"

                           docker buildx build \
                        --platform linux/amd64 \
                           --load \
                    -t "$service:$BUILD_NUMBER" \
                            "$WORKSPACE/$service"
                                             done
                '''
            }
        }

        stage('Push Docker Images') {
            steps {
                withCredentials([
                    usernamePassword(
                        credentialsId: 'dockerhub-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME',
                        passwordVariable: 'DOCKERHUB_TOKEN'
                    )
                ]) {
                    sh '''
                        set -eu

                        trap 'docker logout >/dev/null 2>&1 || true' EXIT

                        echo "$DOCKERHUB_TOKEN" | docker login \
                            -u "$DOCKERHUB_USERNAME" \
                            --password-stdin

                        for service in auth-service order-service payment-service frontend; do
                            echo "Pushing $service image"

                            docker tag \
                                "$service:$BUILD_NUMBER" \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"

                            docker push \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"
                        done
                    '''
                }
            }
        }

        stage('Deploy to Docker Compose') {
            steps {
                withCredentials([
                    usernamePassword(
                        credentialsId: 'dockerhub-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME',
                        passwordVariable: 'DOCKERHUB_TOKEN'
                    ),
                    string(
                        credentialsId: 'internal-secret',
                        variable: 'INTERNAL_SECRET'
                    ),
                    string(
                        credentialsId: 'STRIPE_SECRET_KEY',
                        variable: 'STRIPE_SECRET_KEY'
                    ),
                    string(
                        credentialsId: 'STRIPE_WEBHOOK_SECRET',
                        variable: 'STRIPE_WEBHOOK_SECRET'
                    )
                ]) {
                    sh '''
                        set -eu

                        export IMAGE_TAG="$BUILD_NUMBER"
                        export DOCKER_DEFAULT_PLATFORM=linux/amd64

                        trap 'docker logout >/dev/null 2>&1 || true' EXIT

                        echo "Logging in to Docker Hub..."

                        echo "$DOCKERHUB_TOKEN" | docker login \
                            -u "$DOCKERHUB_USERNAME" \
                            --password-stdin

                        echo "Validating deployment configuration..."

                        docker compose \
                            -p ecom_microservices-monorepo \
                            -f "$WORKSPACE/docker-compose.yml" \
                            config --quiet

                        echo "Pulling Docker images for build $IMAGE_TAG..."

                        docker compose \
                            -p ecom_microservices-monorepo \
                            -f "$WORKSPACE/docker-compose.yml" \
                            pull

                        echo "Deploying all four microservices..."

                        docker compose \
                            -p ecom_microservices-monorepo \
                            -f "$WORKSPACE/docker-compose.yml" \
                            up -d --remove-orphans --wait --wait-timeout 120

                        echo "Deployment status:"

                        docker compose \
                            -p ecom_microservices-monorepo \
                            -f "$WORKSPACE/docker-compose.yml" \
                            ps

                        echo "Deployment completed successfully!"
                    '''
                }
            }
        }
    }

    post {
        success {
            echo 'CI/CD pipeline and automatic deployment completed successfully!'
        }

        failure {
            echo 'Pipeline failed. Please check the console output.'
        }

        always {
            echo 'Jenkins pipeline execution finished.'
        }
    }
}
